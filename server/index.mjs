import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { getWindowsDesktopWallpaper } from './discovery.mjs';
import { WallpaperInventory } from './inventory.mjs';
import { createMediaOrigin } from './media-origin.mjs';
import { extractEmbeddedMp4 } from './mp4-extract.mjs';
import { readActiveDaemonInfo, RotationManager } from './rotation.mjs';
import { PluginStore } from './store.mjs';
import { applyWallpaperToTheme, MAX_WALLPAPER_BYTES, parseSchemeColor } from './theme-writer.mjs';
import { detectFfmpeg, transcodeToAnimatedWebp } from './transcoder.mjs';
import { isProcessAlive, probeLiveDaemon, startLiveDaemon } from '../daemon/runtime.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const APP_URI = 'ui://wallpaper-engine/studio.html';
const APP_MIME = 'text/html;profile=mcp-app';
const APP_ONLY_META = { ui: { visibility: ['app'] } };

function parseCliArgs(argv) {
  const args = { noLive: false, noCdp: false };
  for (const arg of argv) {
    if (arg.startsWith('--plugin-root=')) {
      args.pluginRoot = arg.slice('--plugin-root='.length);
    } else if (arg.startsWith('--data-dir=')) {
      args.dataDir = arg.slice('--data-dir='.length);
    } else if (arg === '--no-live') {
      args.noLive = true;
    } else if (arg === '--no-cdp') {
      args.noCdp = true;
    }
  }
  return args;
}

function tryAcquireOwnerLock(lockPath) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      fs.writeFileSync(fd, String(process.pid), 'utf8');
      fs.closeSync(fd);
      return true;
    } catch (err) {
      if (!err || err.code !== 'EEXIST') return false;
      try {
        const raw = fs.readFileSync(lockPath, 'utf8').trim();
        const holderPid = Number(raw);
        const stat = fs.statSync(lockPath);
        const stale = (holderPid > 0 && !isProcessAlive(holderPid)) || (Date.now() - stat.mtimeMs > 10_000);
        if (stale) {
          try { fs.unlinkSync(lockPath); } catch {}
          continue;
        }
      } catch {
        continue;
      }
      return false;
    }
  }
  return false;
}

function releaseOwnerLock(lockPath) {
  try {
    if (fs.existsSync(lockPath)) {
      const raw = fs.readFileSync(lockPath, 'utf8').trim();
      if (Number(raw) === process.pid) fs.unlinkSync(lockPath);
    }
  } catch {}
}

function jsonText(payload) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

function errorResult(message) {
  return {
    isError: true,
    content: [{ type: 'text', text: String(message) }],
    structuredContent: { error: String(message) },
  };
}

function extFromContentType(ct, fallback = 'webp') {
  const lower = String(ct || '').toLowerCase();
  if (lower.includes('png')) return 'png';
  if (lower.includes('jpeg') || lower.includes('jpg')) return 'jpg';
  if (lower.includes('webp')) return 'webp';
  if (lower.includes('webm')) return 'webm';
  if (lower.includes('mp4')) return 'mp4';
  return fallback;
}

function decodeBase64Payload(b64, maxBytes = MAX_WALLPAPER_BYTES) {
  if (typeof b64 !== 'string' || !b64) return null;
  const commaIdx = b64.indexOf(',');
  const raw = commaIdx !== -1 && b64.slice(0, commaIdx).includes('base64')
    ? b64.slice(commaIdx + 1)
    : b64;
  const compactLen = raw.replace(/\s+/g, '').length;
  const padding = raw.trimEnd().endsWith('==') ? 2 : (raw.trimEnd().endsWith('=') ? 1 : 0);
  const estimatedBytes = Math.floor((compactLen * 3) / 4) - padding;
  if (estimatedBytes > maxBytes) {
    throw new Error(`Base64 payload exceeds ${Math.round(maxBytes / 1024 / 1024)} MiB limit (estimated ${(estimatedBytes / 1024 / 1024).toFixed(2)} MiB)`);
  }
  return Buffer.from(raw, 'base64');
}

async function main() {
  const cli = parseCliArgs(process.argv.slice(2));
  const noLive = Boolean(cli.noLive || process.env.AGY_WE_NO_LIVE === '1');
  const noCdp = Boolean(cli.noCdp);
  const pluginRoot = path.resolve(cli.pluginRoot || path.resolve(__dirname, '..'));
  const dataDir = path.resolve(
    cli.dataDir || path.join(os.homedir(), '.gemini', 'config', 'plugin-data', 'agy-wallpaper-engine'),
  );
  const ownerLockPath = path.join(dataDir, 'daemon-owner.lock');
  const engineDir = path.join(pluginRoot, 'dist', 'webwallgl');
  const appHtmlPath = process.env.AGY_WE_APP_HTML
    ? path.resolve(process.env.AGY_WE_APP_HTML)
    : path.join(pluginRoot, 'dist', 'app.html');

  const store = new PluginStore(dataDir);
  try { store.pruneStaleCaches(); } catch {}
  const inventory = new WallpaperInventory();
  const locations = inventory.scan(store.get());

  let liveDaemon = null;
  let manuallyTornDown = false;
  let shuttingDown = false;
  let ensuringLive = false;

  const ensureEmbeddedLive = async () => {
    if (shuttingDown || manuallyTornDown || liveDaemon || noLive || ensuringLive) return;
    if (store.get().live?.autoStartWithMcp === false) return;
    ensuringLive = true;
    const locked = tryAcquireOwnerLock(ownerLockPath);
    if (!locked) {
      ensuringLive = false;
      return;
    }
    try {
      const probe = await probeLiveDaemon(dataDir);
      if (probe.alive) return;
      liveDaemon = await startLiveDaemon({
        embedded: true,
        exitWithHost: !noCdp,
        noCdp,
        dataDir,
        engineDir,
        pluginRoot: fs.existsSync(path.join(pluginRoot, 'themes')) ? pluginRoot : null,
        onTeardown: () => {
          manuallyTornDown = true;
          liveDaemon = null;
        },
      });
      rotation.stop();
      process.stderr.write(`[agy-wallpaper-engine] embedded live layer started (pid=${process.pid}, origin=${liveDaemon.mediaOrigin.origin})\n`);
    } catch (err) {
      process.stderr.write(`[agy-wallpaper-engine] failed to start embedded live layer: ${err?.message || err}\n`);
    } finally {
      releaseOwnerLock(ownerLockPath);
      ensuringLive = false;
    }
  };

  const mediaOrigin = await createMediaOrigin({
    inventory,
    store,
    engineDir,
    dataDir,
    desktopFallbackGetter: () => getWindowsDesktopWallpaper(),
  });

  const rotation = new RotationManager({
    pluginRoot,
    store,
    inventory,
    dataDir,
    mode: 'mcp',
  });
  rotation.start();

  const cspMeta = {
    prefersBorder: false,
    csp: {
      connectDomains: [mediaOrigin.origin],
      resourceDomains: [mediaOrigin.origin],
      frameDomains: [mediaOrigin.origin],
    },
  };

  const server = new McpServer(
    { name: 'agy-wallpaper-engine', version: '0.1.0' },
    { capabilities: { resources: {}, tools: {} } },
  );

  const bootstrapPayload = () => {
    const settings = store.get();
    const desktop = inventory.syncCurrentDesktop(settings);
    const ffmpeg = detectFfmpeg(settings.ffmpegPath);
    return {
      mediaOrigin: mediaOrigin.origin,
      sessionToken: mediaOrigin.sessionToken,
      controlToken: mediaOrigin.controlToken,
      libraryStats: {
        total: inventory.itemsByToken.size,
        weConfigFound: Boolean(locations?.configPath),
        workshopCount: locations?.workshopDirs?.length || 0,
        installDirs: locations?.installDirs || [],
      },
      desktop,
      settings,
      ffmpeg: { found: ffmpeg.found, version: ffmpeg.version, path: ffmpeg.path },
    };
  };

  // Single UI resource with dynamic loopback CSP origin
  server.registerResource(
    'wallpaper-studio-ui',
    APP_URI,
    {
      title: 'Wallpaper Engine Studio',
      description: 'Interactive Wallpaper Engine library, WebWallGL stage, frosted-glass baker, and rotation studio.',
      mimeType: APP_MIME,
      _meta: { ui: cspMeta },
    },
    async () => {
      if (!fs.existsSync(appHtmlPath)) {
        throw new Error(`Studio UI HTML not built at ${appHtmlPath}`);
      }
      const html = fs.readFileSync(appHtmlPath, 'utf8');
      return {
        contents: [
          {
            uri: APP_URI,
            mimeType: APP_MIME,
            text: html,
            _meta: { ui: cspMeta },
          },
        ],
      };
    },
  );

  // ONLY model-visible tool (minimal declaration to keep token overhead near zero)
  server.registerTool(
    'open_wallpaper_studio',
    {
      title: 'Wallpaper Engine',
      description: 'Open the Wallpaper Engine studio panel.',
      inputSchema: {
        view: z.enum(['library', 'stage', 'appearance', 'rotation']).optional(),
        query: z.string().optional(),
      },
      _meta: {
        ui: { resourceUri: APP_URI },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'Wallpaper Engine', hideFloatingComposer: true },
            { type: 'global', title: 'Wallpaper Engine' },
          ],
        },
      },
    },
    async (args = {}) => {
      const boot = bootstrapPayload();
      return {
        content: [
          {
            type: 'text',
            text: `Opened Wallpaper Engine Studio (${boot.libraryStats.total} wallpapers discovered).`,
          },
        ],
        structuredContent: {
          initialView: args.view || 'library',
          initialQuery: args.query || '',
          ...boot,
        },
      };
    },
  );

  // --- App-only tools (hidden from model; zero token overhead) ---

  server.registerTool(
    'list_wallpapers',
    {
      title: 'List wallpapers',
      inputSchema: {
        search: z.string().optional(),
        type: z.string().optional(),
        includeHidden: z.boolean().optional(),
        onlyFavorites: z.boolean().optional(),
        offset: z.number().optional(),
        limit: z.number().optional(),
        rescan: z.boolean().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args = {}) => {
      const settings = store.get();
      if (args.rescan) inventory.scan(settings);
      const result = inventory.list(args, settings);
      return jsonText({
        ...result,
        mediaOrigin: mediaOrigin.origin,
        sessionToken: mediaOrigin.sessionToken,
      });
    },
  );

  server.registerTool(
    'get_wallpaper_props',
    {
      title: 'Get wallpaper properties',
      inputSchema: { token: z.string() },
      _meta: APP_ONLY_META,
    },
    async ({ token }) => {
      const item = inventory.getItem(token);
      if (!item) return errorResult('Wallpaper not found');
      return jsonText({
        token,
        title: item.title,
        type: item.type,
        schemeColor: item.schemeColor,
        accentHex: parseSchemeColor(item.schemeColor) || '#6366f1',
        sceneEntryType: item.sceneEntryType,
        sceneEntryFile: item.sceneEntryFile,
        entryFile: item.entryFile,
        properties: item.properties,
        rawProject: item.rawProject,
        overrides: store.getProps(token),
      });
    },
  );

  server.registerTool(
    'save_wallpaper_props',
    {
      title: 'Save wallpaper property overrides',
      inputSchema: {
        token: z.string(),
        values: z.record(z.string(), z.unknown()),
      },
      _meta: APP_ONLY_META,
    },
    async ({ token, values }) => {
      try {
        const saved = store.saveProps(token, values);
        return jsonText({ token, overrides: saved });
      } catch (err) {
        return errorResult(err.message || String(err));
      }
    },
  );

  server.registerTool(
    'get_settings',
    {
      title: 'Get plugin settings',
      inputSchema: {},
      _meta: APP_ONLY_META,
    },
    async () => jsonText({ settings: store.get(), ...bootstrapPayload() }),
  );

  server.registerTool(
    'save_settings',
    {
      title: 'Save plugin settings',
      inputSchema: {
        patch: z.record(z.string(), z.unknown()),
        rescan: z.boolean().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async ({ patch, rescan }) => {
      try {
        const updated = store.save(patch);
        if (rescan || patch.customFolders !== undefined || patch.imports !== undefined) {
          inventory.scan(updated);
        }
        if (patch.rotation !== undefined) {
          rotation.start();
        }
        if (patch.live && typeof patch.live === 'object' && 'autoStartWithMcp' in patch.live) {
          if (updated.live?.autoStartWithMcp === false) {
            if (liveDaemon) {
              const old = liveDaemon;
              liveDaemon = null;
              await old.close(true).catch(() => {});
            }
          } else {
            manuallyTornDown = false;
            ensureEmbeddedLive().catch(() => {});
          }
        }
        return jsonText({
          settings: updated,
          total: inventory.itemsByToken.size,
        });
      } catch (err) {
        return errorResult(err.message || String(err));
      }
    },
  );

  server.registerTool(
    'sync_current_desktop',
    {
      title: 'Sync current desktop wallpaper',
      inputSchema: {
        rescan: z.boolean().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args = {}) => {
      const settings = store.get();
      if (args.rescan) inventory.scan(settings);
      return jsonText(inventory.syncCurrentDesktop(settings));
    },
  );

  server.registerTool(
    'extract_fallback_media',
    {
      title: 'Extract embedded MP4 fallback from scene.pkg',
      inputSchema: { token: z.string() },
      _meta: APP_ONLY_META,
    },
    async ({ token }) => {
      const item = inventory.getItem(token);
      if (!item) return errorResult('Wallpaper not found');
      if (item.type !== 'scene' || item.sceneEntryType !== 'pkg') {
        return jsonText({ found: false, reason: 'Wallpaper is not a packaged scene.pkg' });
      }
      const pkgPath = inventory.resolveSafePath(token, 'scene.pkg');
      if (!pkgPath) return jsonText({ found: false, reason: 'scene.pkg is missing' });
      const res = extractEmbeddedMp4(pkgPath, dataDir, token);
      if (!res.found) return jsonText(res);
      return jsonText({
        found: true,
        entryName: res.entryName,
        size: res.size,
        cached: res.cached,
        url: `${mediaOrigin.origin}/${mediaOrigin.sessionToken}/media/${token}?fallback=mp4`,
      });
    },
  );

  server.registerTool(
    'apply_baked_wallpaper',
    {
      title: 'Apply baked wallpaper to Antigravity themes',
      inputSchema: {
        token: z.string().optional(),
        title: z.string().optional(),
        homeUploadId: z.string().optional(),
        chatUploadId: z.string().optional(),
        homeBase64: z.string().optional(),
        chatBase64: z.string().optional(),
        homeExt: z.string().optional(),
        chatExt: z.string().optional(),
        accentHex: z.string().optional(),
        homeOpacity: z.number().optional(),
        chatOpacity: z.number().optional(),
        glassAlpha: z.number().optional(),
        rendering: z.enum(['auto', 'pixelated']).optional(),
        mode: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      try {
        let homeBuffer = null;
        let chatBuffer = null;
        let homeExt = args.homeExt || 'webp';
        let chatExt = args.chatExt || 'webp';

        if (args.homeUploadId) {
          const up = mediaOrigin.consumeUpload(args.homeUploadId);
          if (!up) return errorResult('Home upload expired or not found');
          homeBuffer = up.buffer;
          homeExt = extFromContentType(up.contentType, homeExt);
        } else if (args.homeBase64) {
          homeBuffer = decodeBase64Payload(args.homeBase64);
        }

        if (args.chatUploadId) {
          const up = mediaOrigin.consumeUpload(args.chatUploadId);
          if (!up) return errorResult('Chat upload expired or not found');
          chatBuffer = up.buffer;
          chatExt = extFromContentType(up.contentType, chatExt);
        } else if (args.chatBase64) {
          chatBuffer = decodeBase64Payload(args.chatBase64);
        }

        if (!homeBuffer && !chatBuffer) {
          return errorResult('Provide at least one baked Home or Chat wallpaper image.');
        }

        if (homeBuffer && homeBuffer.length > MAX_WALLPAPER_BYTES) {
          return errorResult(`Home image exceeds 4 MiB (${(homeBuffer.length / 1024 / 1024).toFixed(2)} MiB).`);
        }
        if (chatBuffer && chatBuffer.length > MAX_WALLPAPER_BYTES) {
          return errorResult(`Chat image exceeds 4 MiB (${(chatBuffer.length / 1024 / 1024).toFixed(2)} MiB).`);
        }

        const settings = store.get();
        const accentHex = args.accentHex || settings.appearance.accentHex || '#6366f1';
        const homeOpacity = args.homeOpacity ?? settings.appearance.homeOpacity;
        const chatOpacity = args.chatOpacity ?? settings.appearance.chatOpacity;
        const glassAlpha = args.glassAlpha ?? settings.appearance.glassAlpha;
        const rendering = args.rendering ?? settings.appearance.rendering;

        const applied = applyWallpaperToTheme({
          pluginRoot,
          homeBuffer,
          chatBuffer,
          homeExt,
          chatExt,
          accentHex,
          homeOpacity,
          chatOpacity,
          glassAlpha,
          rendering,
        });

        if (args.token) {
          store.saveBakedCache(args.token, {
            homeBuffer,
            chatBuffer,
            homeExt,
            chatExt,
            accentHex,
          });
        }

        const item = args.token ? inventory.getItem(args.token) : null;
        store.save({
          activeWallpaper: {
            token: args.token || null,
            title: args.title || item?.title || 'Custom Wallpaper',
            appliedAt: Date.now(),
            homeAsset: applied.homeAsset,
            chatAsset: applied.chatAsset,
            homeBytes: applied.homeBytes,
            chatBytes: applied.chatBytes,
            accentHex,
            mode: args.mode || 'static',
          },
        });

        return jsonText({ ok: true, ...applied, accentHex });
      } catch (err) {
        return errorResult(err.message || String(err));
      }
    },
  );

  server.registerTool(
    'save_custom_cover',
    {
      title: 'Save custom cover screenshot for a wallpaper',
      inputSchema: {
        token: z.string(),
        uploadId: z.string(),
      },
      _meta: APP_ONLY_META,
    },
    async ({ token, uploadId }) => {
      const up = mediaOrigin.consumeUpload(uploadId);
      if (!up) return errorResult('Upload expired or not found');
      const ext = extFromContentType(up.contentType, 'webp');
      store.saveCustomCover(token, up.buffer, ext);
      return jsonText({
        ok: true,
        token,
        previewUrl: `${mediaOrigin.origin}/${mediaOrigin.sessionToken}/preview/${token}?t=${Date.now()}`,
      });
    },
  );

  server.registerTool(
    'import_local_wallpaper',
    {
      title: 'Import local image or video wallpaper',
      inputSchema: {
        title: z.string().optional(),
        filename: z.string().optional(),
        uploadId: z.string(),
      },
      _meta: APP_ONLY_META,
    },
    async ({ title, filename, uploadId }) => {
      const up = mediaOrigin.consumeUpload(uploadId);
      if (!up) return errorResult('Upload expired or not found');
      const fromName = filename ? path.extname(filename).toLowerCase().replace(/^\./, '') : '';
      const ext = ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'mp4', 'webm', 'mov', 'mkv', 'm4v'].includes(fromName)
        ? fromName
        : extFromContentType(up.contentType, 'png');
      const displayTitle = title || (filename ? path.basename(filename, path.extname(filename)) : 'Imported Wallpaper');
      const entry = store.saveImportedMedia(displayTitle, up.buffer, ext);
      inventory.scan(store.get());
      const item = inventory.getItem(entry.token);
      return jsonText({
        ok: true,
        token: entry.token,
        item: item ? inventory.toPublicItem(item, store.get()) : null,
      });
    },
  );

  server.registerTool(
    'probe_ffmpeg',
    {
      title: 'Detect ffmpeg availability',
      inputSchema: { pathOverride: z.string().optional() },
      _meta: APP_ONLY_META,
    },
    async ({ pathOverride }) => {
      const settings = store.get();
      if (typeof pathOverride === 'string') {
        store.save({ ffmpegPath: pathOverride });
      }
      const res = detectFfmpeg(typeof pathOverride === 'string' ? pathOverride : settings.ffmpegPath);
      return jsonText(res);
    },
  );

  server.registerTool(
    'bake_video_wallpaper',
    {
      title: 'Transcode video or recording into animated WebP',
      inputSchema: {
        token: z.string().optional(),
        title: z.string().optional(),
        sourceUploadId: z.string().optional(),
        useFallbackMp4: z.boolean().optional(),
        homeEnabled: z.boolean().default(true),
        chatEnabled: z.boolean().default(true),
        startSec: z.number().default(0),
        durationSec: z.number().default(5),
        fps: z.number().default(15),
        width: z.number().default(1280),
        chatBlur: z.number().default(10),
        homeBlur: z.number().default(0),
        homeScrim: z.number().default(0.14),
        chatScrim: z.number().default(0.50),
        accentHex: z.string().optional(),
        homeOpacity: z.number().optional(),
        chatOpacity: z.number().optional(),
        glassAlpha: z.number().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const settings = store.get();
      const ff = detectFfmpeg(settings.ffmpegPath);
      if (!ff.found) {
        return errorResult('ffmpeg not found. Configure ffmpeg path in Settings to enable animated WebP.');
      }

      let inputPath = null;
      let tempInput = null;
      try {
        if (args.sourceUploadId) {
          const up = mediaOrigin.consumeUpload(args.sourceUploadId);
          if (!up) return errorResult('Recorded upload expired or not found');
          const ext = extFromContentType(up.contentType, 'webm');
          tempInput = path.join(dataDir, 'tmp', `rec-${Date.now()}.${ext}`);
          fs.mkdirSync(path.dirname(tempInput), { recursive: true });
          fs.writeFileSync(tempInput, up.buffer);
          inputPath = tempInput;
        } else if (args.token) {
          if (args.useFallbackMp4) {
            const extractedDir = path.join(dataDir, 'extracted');
            for (const ext of ['.mp4', '.webm']) {
              const p = path.join(extractedDir, `${args.token}${ext}`);
              if (fs.existsSync(p)) { inputPath = p; break; }
            }
          } else {
            const item = inventory.getItem(args.token);
            if (!item || !item.entryFile) return errorResult('Video item not found');
            inputPath = inventory.resolveSafePath(args.token, item.entryFile);
          }
        }

        if (!inputPath || !fs.existsSync(inputPath)) {
          return errorResult('No input video file found for animated baking');
        }

        const outDir = path.join(dataDir, 'tmp');
        fs.mkdirSync(outDir, { recursive: true });
        let homeBuffer = null;
        let chatBuffer = null;
        let homeMeta = null;
        let chatMeta = null;

        if (args.homeEnabled) {
          const outHome = path.join(outDir, `home-${Date.now()}.webp`);
          homeMeta = await transcodeToAnimatedWebp({
            ffmpegPath: ff.path,
            inputPath,
            outputPath: outHome,
            startSec: args.startSec,
            durationSec: args.durationSec,
            width: args.width,
            fps: args.fps,
            blurPx: args.homeBlur,
            scrimAlpha: args.homeScrim,
          });
          homeBuffer = fs.readFileSync(outHome);
          try { fs.unlinkSync(outHome); } catch {}
        }

        if (args.chatEnabled) {
          const outChat = path.join(outDir, `chat-${Date.now()}.webp`);
          chatMeta = await transcodeToAnimatedWebp({
            ffmpegPath: ff.path,
            inputPath,
            outputPath: outChat,
            startSec: args.startSec,
            durationSec: args.durationSec,
            width: Math.min(args.width, 1024),
            fps: args.fps,
            blurPx: args.chatBlur,
            scrimAlpha: args.chatScrim,
          });
          chatBuffer = fs.readFileSync(outChat);
          try { fs.unlinkSync(outChat); } catch {}
        }

        const accentHex = args.accentHex || settings.appearance.accentHex || '#6366f1';
        const applied = applyWallpaperToTheme({
          pluginRoot,
          homeBuffer,
          chatBuffer,
          homeExt: 'webp',
          chatExt: 'webp',
          accentHex,
          homeOpacity: args.homeOpacity ?? settings.appearance.homeOpacity,
          chatOpacity: args.chatOpacity ?? settings.appearance.chatOpacity,
          glassAlpha: args.glassAlpha ?? settings.appearance.glassAlpha,
          rendering: settings.appearance.rendering,
        });

        if (args.token) {
          store.saveBakedCache(args.token, { homeBuffer, chatBuffer, homeExt: 'webp', chatExt: 'webp', accentHex });
        }

        const item = args.token ? inventory.getItem(args.token) : null;
        store.save({
          activeWallpaper: {
            token: args.token || null,
            title: args.title || item?.title || 'Animated Wallpaper',
            appliedAt: Date.now(),
            homeAsset: applied.homeAsset,
            chatAsset: applied.chatAsset,
            homeBytes: applied.homeBytes,
            chatBytes: applied.chatBytes,
            accentHex,
            mode: 'animated',
          },
        });

        return jsonText({ ok: true, ...applied, homeMeta, chatMeta, accentHex });
      } catch (err) {
        return errorResult(err.message || String(err));
      } finally {
        if (tempInput) {
          try { fs.unlinkSync(tempInput); } catch {}
        }
      }
    },
  );

  server.registerTool(
    'manage_rotation',
    {
      title: 'Manage wallpaper rotation playlist and schedule',
      inputSchema: {
        action: z.enum(['status', 'toggle', 'add', 'remove', 'configure', 'next']),
        token: z.string().optional(),
        enabled: z.boolean().optional(),
        intervalMinutes: z.number().optional(),
        shuffle: z.boolean().optional(),
        playlist: z.array(z.string()).optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const activeDaemon = readActiveDaemonInfo(dataDir);
      if (activeDaemon) {
        try {
          const resp = await fetch(`${activeDaemon.mediaOrigin}/${activeDaemon.sessionToken}/api/rotation`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-AGY-WE-Control': activeDaemon.controlToken,
            },
            body: JSON.stringify(args),
            signal: AbortSignal.timeout(2500),
          });
          if (resp.ok) {
            const payload = await resp.json();
            rotation.stop();
            return jsonText({
              rotation: payload.rotation,
              rotated: args.action === 'next' ? Boolean(payload.activeItem) : undefined,
              token: payload.activeItem?.token,
              title: payload.activeItem?.title,
              proxiedToDaemon: true,
            });
          }
        } catch {
          // Daemon became unreachable; fall through to local RotationManager
        }
      }

      if (args.action === 'next') {
        const res = await rotation.rotateNext();
        return jsonText({ rotation: store.get().rotation, ...res });
      }

      if (args.action !== 'status') {
        store.update((cur) => {
          const rot = { ...cur.rotation, playlist: [...cur.rotation.playlist] };
          if (args.action === 'add' && args.token) {
            if (!rot.playlist.includes(args.token)) rot.playlist.push(args.token);
          } else if (args.action === 'remove' && args.token) {
            rot.playlist = rot.playlist.filter((t) => t !== args.token);
          } else if (args.action === 'toggle' || args.action === 'configure') {
            if (typeof args.enabled === 'boolean') rot.enabled = args.enabled;
            if (typeof args.intervalMinutes === 'number') rot.intervalMinutes = Math.max(1, args.intervalMinutes);
            if (typeof args.shuffle === 'boolean') rot.shuffle = args.shuffle;
            if (Array.isArray(args.playlist)) rot.playlist = args.playlist;
          }
          return { rotation: rot };
        });
        rotation.start();
      }

      return jsonText({ rotation: store.get().rotation });
    },
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);

  // Start embedded live layer asynchronously after MCP handshake completes
  ensureEmbeddedLive().catch(() => {});

  const standbyTimer = noLive ? null : setInterval(() => {
    ensureEmbeddedLive().catch(() => {});
  }, 6000);
  if (standbyTimer && typeof standbyTimer.unref === 'function') standbyTimer.unref();

  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (standbyTimer) clearInterval(standbyTimer);
    rotation.stop();
    if (liveDaemon) {
      const ld = liveDaemon;
      liveDaemon = null;
      await ld.close(true).catch(() => {});
    }
    await mediaOrigin.close().catch(() => {});
    process.exit(0);
  };
  transport.onclose = () => { shutdown().catch(() => process.exit(0)); };
  process.stdin.once('end', () => { shutdown().catch(() => process.exit(0)); });
  process.stdin.once('close', () => { shutdown().catch(() => process.exit(0)); });
  process.on('SIGINT', () => { shutdown().catch(() => process.exit(0)); });
  process.on('SIGTERM', () => { shutdown().catch(() => process.exit(0)); });
  process.on('SIGHUP', () => { shutdown().catch(() => process.exit(0)); });
}

main().catch((err) => {
  process.stderr.write(`[agy-wallpaper-engine] fatal: ${err?.stack || err}\n`);
  process.exit(1);
});
