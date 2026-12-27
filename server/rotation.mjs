import fs from 'node:fs';
import path from 'node:path';
import { applyWallpaperToTheme, MAX_WALLPAPER_BYTES, parseSchemeColor } from './theme-writer.mjs';

export function readActiveDaemonInfo(dataDir) {
  if (!dataDir) return null;
  const daemonFile = path.join(dataDir, 'daemon.json');
  if (!fs.existsSync(daemonFile)) return null;
  try {
    const info = JSON.parse(fs.readFileSync(daemonFile, 'utf8'));
    if (!info || !info.pid || !info.mediaOrigin || !info.sessionToken || !info.controlToken) {
      return null;
    }
    try {
      process.kill(info.pid, 0);
    } catch (err) {
      if (err && err.code === 'ESRCH') return null;
      // EPERM means process exists under different privileges
    }
    return info;
  } catch {
    return null;
  }
}

export class RotationManager {
  constructor({ pluginRoot = null, store, inventory, dataDir = null, mode = 'mcp', onApply = null }) {
    this.pluginRoot = pluginRoot;
    this.store = store;
    this.inventory = inventory;
    this.dataDir = dataDir || store?.dataDir || null;
    this.mode = mode;
    this.onApply = onApply;
    this.timer = null;
  }

  start() {
    this.stop();
    const rot = this.store.get().rotation;
    if (!rot.enabled || rot.playlist.length < 2) return;
    if (this.mode === 'mcp' && readActiveDaemonInfo(this.dataDir)) {
      // Daemon owns scheduled rotation ticks while active; avoid dual competing timers.
      return;
    }
    const intervalMs = Math.max(1, Number(rot.intervalMinutes) || 30) * 60 * 1000;
    this.timer = setInterval(() => {
      if (this.mode === 'mcp' && readActiveDaemonInfo(this.dataDir)) {
        this.stop();
        return;
      }
      this.rotateNext().catch(() => {});
    }, intervalMs);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async rotateNext(opts = {}) {
    const settings = this.store.get();
    const playlist = settings.rotation.playlist.filter((t) => Boolean(this.inventory.getItem(t)));
    if (playlist.length === 0) {
      return { rotated: false, reason: 'Playlist is empty' };
    }

    let nextIndex = 0;
    if (settings.rotation.shuffle && playlist.length > 1) {
      const curMod = Number(settings.rotation.currentIndex) % playlist.length;
      do {
        nextIndex = Math.floor(Math.random() * playlist.length);
      } while (nextIndex === curMod);
    } else {
      nextIndex = (Number(settings.rotation.currentIndex) + 1) % playlist.length;
    }

    const token = playlist[nextIndex];
    const item = this.inventory.getItem(token);
    if (!item) {
      return { rotated: false, reason: 'Item missing' };
    }

    const appearance = settings.appearance;
    const canWriteTheme = Boolean(
      this.pluginRoot && (opts.applyTheme === true || fs.existsSync(path.join(this.pluginRoot, 'themes'))),
    );
    let accentHex = parseSchemeColor(item.schemeColor) || appearance.accentHex || '#6366f1';
    let applied = null;

    if (canWriteTheme) {
      const cached = this.store.loadBakedCache(token);
      let homeBuffer = null;
      let chatBuffer = null;
      let homeExt = 'webp';
      let chatExt = 'webp';

      if (cached && (cached.homeBuffer || cached.chatBuffer)) {
        homeBuffer = appearance.homeEnabled ? cached.homeBuffer : null;
        chatBuffer = appearance.chatEnabled ? cached.chatBuffer : null;
        homeExt = cached.homeExt || 'webp';
        chatExt = cached.chatExt || 'webp';
        accentHex = cached.accentHex || accentHex;
      } else {
        const coverPath = this.store.getCustomCoverPath(token)
          || this.store.getLiveFramePath?.(token)
          || (item.previewFile ? this.inventory.resolveSafePath(token, item.previewFile) : null);
        if (coverPath && fs.existsSync(coverPath)) {
          const buf = fs.readFileSync(coverPath);
          const ext = path.extname(coverPath).toLowerCase().replace(/^\./, '');
          if (buf.length <= MAX_WALLPAPER_BYTES && ['webp', 'png', 'jpg', 'jpeg'].includes(ext)) {
            if (appearance.homeEnabled) {
              homeBuffer = buf;
              homeExt = ext;
            }
            if (appearance.chatEnabled) {
              chatBuffer = buf;
              chatExt = ext;
            }
          }
        }
      }

      if (homeBuffer || chatBuffer) {
        applied = applyWallpaperToTheme({
          pluginRoot: this.pluginRoot,
          homeBuffer,
          chatBuffer,
          homeExt,
          chatExt,
          accentHex,
          homeOpacity: appearance.homeOpacity,
          chatOpacity: appearance.chatOpacity,
          glassAlpha: appearance.glassAlpha,
          rendering: appearance.rendering,
        });
      } else if (this.mode !== 'daemon' && !settings.live?.enabled) {
        return { rotated: false, reason: `No cached or valid static image available for "${item.title}"` };
      }
    }

    this.store.update((cur) => ({
      rotation: {
        ...cur.rotation,
        currentIndex: nextIndex,
        lastRotatedAt: Date.now(),
      },
      live: {
        ...cur.live,
        activeToken: token,
        enabled: this.mode === 'daemon' ? true : cur.live.enabled,
      },
      activeWallpaper: {
        token,
        title: item.title,
        appliedAt: Date.now(),
        homeAsset: applied?.homeAsset ?? cur.activeWallpaper?.homeAsset ?? null,
        chatAsset: applied?.chatAsset ?? cur.activeWallpaper?.chatAsset ?? null,
        accentHex,
        mode: applied ? 'rotation' : 'live-rotation',
      },
    }));

    if (typeof this.onApply === 'function') this.onApply({ token, item, applied });
    return { rotated: true, token, title: item.title, nextIndex, applied };
  }
}
