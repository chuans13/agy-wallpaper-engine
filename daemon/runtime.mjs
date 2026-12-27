import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getWindowsDesktopWallpaper } from '../server/discovery.mjs';
import { WallpaperInventory } from '../server/inventory.mjs';
import { createMediaOrigin } from '../server/media-origin.mjs';
import { extractEmbeddedMp4, extractEmbeddedTexImage } from '../server/mp4-extract.mjs';
import { readActiveDaemonInfo, RotationManager } from '../server/rotation.mjs';
import { extractPresetSnapshot, parsePresetSnapshot } from '../server/settings-schema.mjs';
import { PluginStore } from '../server/store.mjs';
import { connectCdpTarget, discoverActiveCdpPort, listEligiblePages } from '../injector/cdp.mjs';
import { buildInjectedClientScript, INJECTED_CLIENT_VERSION } from '../injector/client-layer.mjs';
import { probeHostWindow, TEARDOWN_EXPR } from '../injector/host-probe.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const MAX_CAPTURE_FRAME_BYTES = 4 * 1024 * 1024;

export function isProcessAlive(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  try {
    process.kill(num, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

export async function probeLiveDaemon(dataDir) {
  const daemonFile = path.join(dataDir, 'daemon.json');
  const info = readActiveDaemonInfo(dataDir);
  if (!info) {
    return { alive: false, stale: fs.existsSync(daemonFile), info: null };
  }
  try {
    const resp = await fetch(`${info.mediaOrigin}/${info.sessionToken}/api/state`, {
      method: 'GET',
      headers: { 'X-AGY-WE-Control': info.controlToken },
      signal: AbortSignal.timeout(800),
    });
    if (resp.ok) {
      return { alive: true, stale: false, info };
    }
    return { alive: false, stale: true, info };
  } catch {
    return { alive: false, stale: true, info };
  }
}

function resolveDataDir() {
  const arg = process.argv.find((a) => a.startsWith('--data-dir='));
  if (arg) return path.resolve(arg.slice('--data-dir='.length));
  return path.join(os.homedir(), '.gemini', 'config', 'plugin-data', 'agy-wallpaper-engine');
}

function readJsonBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (chunks.length === 0) { resolve({}); return; }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  const buf = Buffer.from(JSON.stringify(data), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(buf.length),
    'Cache-Control': 'no-cache',
  });
  res.end(buf);
}

function resolveEngineDir(overrideDir) {
  const candidates = [
    overrideDir,
    path.join(__dirname, 'webwallgl'),
    path.join(ROOT, 'dist', 'webwallgl'),
    path.join(ROOT, 'node_modules', 'webwallgl'),
  ].filter(Boolean);
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'webwallgl.global.min.js'))) return dir;
  }
  return path.join(ROOT, 'dist', 'webwallgl');
}

function resolvePluginRootForRotation(options, noCdp) {
  if (options.pluginRoot !== undefined) return options.pluginRoot;
  if (noCdp) return null;
  const deployed = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'agy-wallpaper-engine');
  if (fs.existsSync(path.join(deployed, 'themes'))) return deployed;
  return null;
}

function decodeDataUrlBounded(dataUrl, maxBytes = MAX_CAPTURE_FRAME_BYTES) {
  if (typeof dataUrl !== 'string' || !dataUrl) {
    throw new Error('Missing dataUrl');
  }
  const match = /^data:image\/(webp|png|jpe?g);base64,([\s\S]+)$/i.exec(dataUrl.trim());
  if (!match) {
    throw new Error('Only image/webp, image/png, or image/jpeg data URLs are allowed');
  }
  const rawExt = match[1].toLowerCase();
  const ext = rawExt === 'jpeg' ? 'jpg' : rawExt;
  const b64 = match[2].replace(/\s+/g, '');
  const padding = b64.endsWith('==') ? 2 : (b64.endsWith('=') ? 1 : 0);
  const estimated = Math.floor((b64.length * 3) / 4) - padding;
  if (estimated > maxBytes) {
    throw new Error(`Captured frame exceeds ${Math.round(maxBytes / 1024 / 1024)} MiB limit`);
  }
  const buffer = Buffer.from(b64, 'base64');
  if (buffer.length > maxBytes) {
    throw new Error(`Captured frame exceeds ${Math.round(maxBytes / 1024 / 1024)} MiB limit`);
  }
  return { buffer, ext };
}

export async function startLiveDaemon(options = {}) {
  const dataDir = options.dataDir || resolveDataDir();
  const daemonFile = path.join(dataDir, 'daemon.json');
  const embedded = Boolean(options.embedded);
  const noCdp = Boolean(options.noCdp || process.argv.includes('--no-cdp'));
  const exitWithHost = Boolean(
    options.exitWithHost !== undefined
      ? options.exitWithHost
      : process.argv.includes('--exit-with-host'),
  );
  const onTeardown = typeof options.onTeardown === 'function' ? options.onTeardown : null;

  // CRITICAL: When embedded inside the MCP stdio server, never write to stdout (JSON-RPC stream).
  const log = options.logger?.info
    ? (msg) => options.logger.info(msg)
    : embedded
      ? (msg) => { try { process.stderr.write(`${msg}\n`); } catch {} }
      : (msg) => console.log(msg);
  const logError = options.logger?.error
    ? (msg) => options.logger.error(msg)
    : embedded
      ? (msg) => { try { process.stderr.write(`${msg}\n`); } catch {} }
      : (msg) => console.error(msg);

  const store = new PluginStore(dataDir);
  try { store.pruneStaleCaches(); } catch {}
  const inventory = new WallpaperInventory(options.inventoryOptions);
  inventory.scan(store.get());

  // On first launch (or if activeToken missing), auto-select Monitor0 desktop WE wallpaper
  const initialLive = store.get().live;
  if (!initialLive.activeToken || !inventory.getItem(initialLive.activeToken)) {
    const synced = inventory.syncCurrentDesktop(store.get());
    const matched = synced.monitors.find((m) => m.matched && m.token);
    if (matched) {
      store.save({ live: { activeToken: matched.token, enabled: true } });
    }
  }

  const rotationManager = new RotationManager({
    pluginRoot: resolvePluginRootForRotation(options, noCdp),
    store,
    inventory,
    dataDir,
    mode: 'daemon',
  });
  rotationManager.start();

  const buildActivePayload = () => {
    const settings = store.get();
    const token = settings.live.activeToken;
    const item = token ? inventory.getItem(token) : null;
    return {
      live: settings.live,
      activeItem: item ? inventory.toPublicItem(item, settings) : null,
      properties: item ? item.properties : {},
      overrides: item ? store.getProps(item.token) : {},
      webStorage: item && item.type === 'web' ? store.getWebStorage(item.token) : {},
      hasLiveFrame: Boolean(item && store.getLiveFramePath(item.token)),
      rotation: settings.rotation,
      desktop: inventory.syncCurrentDesktop(settings),
      counts: inventory.list({ limit: 1 }, settings).counts,
      sceneLiveFailures: settings.sceneLiveFailures || {},
    };
  };

  let shutdownFn = null;

  const apiHandler = async (req, res, apiPath, parsedUrl) => {
    if (req.method === 'GET' && apiPath === 'state') {
      sendJson(res, 200, buildActivePayload());
      return;
    }

    if (req.method === 'GET' && apiPath === 'wallpapers') {
      const settings = store.get();
      if (parsedUrl.searchParams.get('rescan') === '1') {
        inventory.scan(settings);
      }
      const listRes = inventory.list({
        search: parsedUrl.searchParams.get('search') || '',
        type: parsedUrl.searchParams.get('type') || 'all',
        offset: Number(parsedUrl.searchParams.get('offset') || 0),
        limit: Number(parsedUrl.searchParams.get('limit') || 200),
      }, settings);
      sendJson(res, 200, listRes);
      return;
    }

    if (apiPath.startsWith('props/')) {
      const token = decodeURIComponent(apiPath.slice('props/'.length));
      const item = inventory.getItem(token);
      if (!item) { sendJson(res, 404, { error: 'Wallpaper not found' }); return; }
      if (req.method === 'GET') {
        sendJson(res, 200, { token, properties: item.properties, overrides: store.getProps(token) });
        return;
      }
      if (req.method === 'POST') {
        try {
          const body = await readJsonBody(req);
          const saved = store.saveProps(token, body.values && typeof body.values === 'object' ? body.values : {});
          sendJson(res, 200, { token, overrides: saved });
        } catch (err) {
          sendJson(res, 400, { error: err?.message || String(err) });
        }
        return;
      }
    }

    if (apiPath.startsWith('web-storage/')) {
      const token = decodeURIComponent(apiPath.slice('web-storage/'.length));
      const item = inventory.getItem(token);
      if (!item) { sendJson(res, 404, { error: 'Wallpaper not found' }); return; }
      if (req.method === 'GET') {
        sendJson(res, 200, { token, data: store.getWebStorage(token) });
        return;
      }
      if (req.method === 'POST') {
        try {
          const body = await readJsonBody(req, 64 * 1024);
          const data = store.updateWebStorage(token, body);
          sendJson(res, 200, { token, data });
        } catch (err) {
          sendJson(res, 400, { error: err?.message || String(err) });
        }
        return;
      }
    }

    if (req.method === 'POST' && apiPath === 'select') {
      const body = await readJsonBody(req);
      const token = body.token || null;
      if (token && !inventory.getItem(token)) {
        sendJson(res, 404, { error: 'Wallpaper token not found' });
        return;
      }
      store.save({ live: { activeToken: token, enabled: token ? true : store.get().live.enabled } });
      sendJson(res, 200, buildActivePayload());
      return;
    }

    if (req.method === 'POST' && apiPath === 'live') {
      try {
        const body = await readJsonBody(req);
        store.save({ live: body });
        sendJson(res, 200, { live: store.get().live });
      } catch (err) {
        sendJson(res, 400, { error: err?.message || String(err) });
      }
      return;
    }

    if (req.method === 'POST' && apiPath === 'favorite') {
      const body = await readJsonBody(req);
      const token = body.token;
      if (!token) { sendJson(res, 400, { error: 'Missing token' }); return; }
      const updated = store.update((cur) => {
        const favs = new Set(cur.favorites);
        if (favs.has(token)) favs.delete(token);
        else favs.add(token);
        return { favorites: [...favs] };
      });
      sendJson(res, 200, { favorites: updated.favorites });
      return;
    }

    if (req.method === 'POST' && apiPath === 'sync-desktop') {
      const body = await readJsonBody(req);
      const settings = store.get();
      inventory.scan(settings);
      const desktop = inventory.syncCurrentDesktop(settings);
      const matched = desktop.monitors.find((m) => m.matched && m.token);
      if (body.apply && matched) {
        store.save({ live: { activeToken: matched.token, enabled: true } });
      }
      sendJson(res, 200, buildActivePayload());
      return;
    }

    if (req.method === 'POST' && apiPath === 'fallback-mp4') {
      const body = await readJsonBody(req);
      const token = body.token;
      const item = token ? inventory.getItem(token) : null;
      if (item && item.type === 'scene' && item.sceneEntryType === 'pkg') {
        const pkgPath = inventory.resolveSafePath(token, 'scene.pkg');
        if (pkgPath) {
          const resMp4 = extractEmbeddedMp4(pkgPath, dataDir, token);
          if (resMp4.found) {
            sendJson(res, 200, {
              found: true,
              kind: 'video',
              source: 'embedded-mp4',
              entryName: resMp4.entryName,
              size: resMp4.size,
              url: `${mediaOrigin.origin}/${mediaOrigin.sessionToken}/media/${encodeURIComponent(token)}?fallback=mp4`,
            });
            return;
          }
          const resTex = extractEmbeddedTexImage(pkgPath, dataDir, token);
          if (resTex.found) {
            sendJson(res, 200, {
              found: true,
              kind: 'image',
              source: 'embedded-tex',
              entryName: resTex.entryName,
              size: resTex.size,
              url: `${mediaOrigin.origin}/${mediaOrigin.sessionToken}/media/${encodeURIComponent(token)}?fallback=tex`,
            });
            return;
          }
        }
      }
      // Tier 3: cached live GPU frame capture
      if (token && store.getLiveFramePath(token)) {
        sendJson(res, 200, {
          found: true,
          kind: 'image',
          source: 'gpu-frame',
          entryName: 'live-capture',
          url: `${mediaOrigin.origin}/${mediaOrigin.sessionToken}/media/${encodeURIComponent(token)}?fallback=gpu`,
        });
        return;
      }
      sendJson(res, 200, { found: false, reason: 'No embedded fallback media or captured frame' });
      return;
    }

    if (req.method === 'POST' && apiPath === 'capture-frame') {
      try {
        const body = await readJsonBody(req, 6 * 1024 * 1024);
        const token = body.token;
        if (!token || !inventory.getItem(token)) {
          sendJson(res, 404, { error: 'Wallpaper token not found' });
          return;
        }
        if (body.clear) {
          store.clearLiveFrame(token);
          sendJson(res, 200, { ok: true, hasLiveFrame: false });
          return;
        }
        const { buffer, ext } = decodeDataUrlBounded(body.dataUrl);
        store.saveLiveFrame(token, buffer, ext);
        sendJson(res, 200, {
          ok: true,
          hasLiveFrame: true,
          size: buffer.length,
          previewUrl: `${mediaOrigin.origin}/${mediaOrigin.sessionToken}/media/${encodeURIComponent(token)}?fallback=gpu&t=${Date.now()}`,
        });
      } catch (err) {
        sendJson(res, 400, { error: err?.message || String(err) });
      }
      return;
    }

    if (req.method === 'POST' && apiPath === 'scene-failure') {
      const body = await readJsonBody(req);
      let nextFailures;
      if (body.clearAll) nextFailures = store.clearSceneFailure(null);
      else if (body.clear && body.token) nextFailures = store.clearSceneFailure(body.token);
      else if (body.token) nextFailures = store.setSceneFailure(body.token, body.reason);
      else nextFailures = store.get().sceneLiveFailures || {};
      sendJson(res, 200, { sceneLiveFailures: nextFailures });
      return;
    }

    if (req.method === 'POST' && apiPath === 'rotation') {
      try {
        const body = await readJsonBody(req);
        if (body.action === 'next') {
          await rotationManager.rotateNext();
        } else if (body.action !== 'status') {
          store.update((cur) => {
            const rot = { ...cur.rotation, playlist: [...cur.rotation.playlist] };
            if (body.action === 'add' && body.token) {
              if (!rot.playlist.includes(body.token)) rot.playlist.push(body.token);
            } else if (body.action === 'remove' && body.token) {
              rot.playlist = rot.playlist.filter((t) => t !== body.token);
            } else if (body.action === 'toggle' || body.action === 'configure') {
              if (typeof body.enabled === 'boolean') rot.enabled = body.enabled;
              if (typeof body.intervalMinutes === 'number') rot.intervalMinutes = Math.max(1, body.intervalMinutes);
              if (typeof body.shuffle === 'boolean') rot.shuffle = body.shuffle;
              if (Array.isArray(body.playlist)) rot.playlist = body.playlist;
            }
            return { rotation: rot };
          });
          rotationManager.start();
        }
        sendJson(res, 200, buildActivePayload());
      } catch (err) {
        sendJson(res, 400, { error: err?.message || String(err) });
      }
      return;
    }

    if (apiPath === 'preset') {
      if (req.method === 'GET') {
        sendJson(res, 200, extractPresetSnapshot(store.get()));
        return;
      }
      if (req.method === 'POST') {
        try {
          const body = await readJsonBody(req);
          const parsed = parsePresetSnapshot(body);
          if (!parsed.ok) {
            sendJson(res, 400, { error: parsed.error });
            return;
          }
          store.save(parsed.patch);
          rotationManager.start();
          sendJson(res, 200, { ...buildActivePayload(), warnings: parsed.warnings });
        } catch (err) {
          sendJson(res, 400, { error: err?.message || String(err) });
        }
        return;
      }
    }

    if (req.method === 'POST' && apiPath === 'teardown') {
      if (activeCdpPort) {
        try {
          fs.mkdirSync(dataDir, { recursive: true });
          fs.writeFileSync(
            path.join(dataDir, 'teardown-host.json'),
            JSON.stringify({ cdpPort: activeCdpPort, at: Date.now() }),
            'utf8',
          );
        } catch {}
      }
      sendJson(res, 200, { ok: true, message: 'Tearing down injected wallpaper layer' });
      if (typeof shutdownFn === 'function') {
        setTimeout(() => shutdownFn(true), 80);
      }
      return;
    }

    sendJson(res, 404, { error: `Unknown API route: ${apiPath}` });
  };

  const mediaOrigin = await createMediaOrigin({
    inventory,
    store,
    engineDir: resolveEngineDir(options.engineDir),
    dataDir,
    desktopFallbackGetter: () => getWindowsDesktopWallpaper(),
    apiHandler,
    onDiag: ({ level, message }) => {
      log(`[agy-we-diag] [${level || 'info'}] ${message || ''}`);
    },
  });

  const apiBase = `${mediaOrigin.origin}/${mediaOrigin.sessionToken}`;
  const clientScript = buildInjectedClientScript({
    apiBase,
    controlToken: mediaOrigin.controlToken,
  });

  const attached = new Map(); // targetId -> { session, scriptId, url }
  let activeCdpPort = null;
  let hadAttachedWindow = false;
  let missingHostStrikes = 0;
  let closing = false;

  const attachToTarget = async (target) => {
    if (attached.has(target.id)) return;
    let session;
    try {
      session = await connectCdpTarget(target.webSocketDebuggerUrl, target.id);
    } catch {
      return;
    }
    try {
      const probe = await probeHostWindow(session);
      if (!probe.ok) {
        session.close();
        return;
      }
      await session.send('Page.enable').catch(() => {});
      const addRes = await session.send('Page.addScriptToEvaluateOnNewDocument', {
        source: clientScript,
      }).catch(() => null);
      const evalRes = await session.send('Runtime.evaluate', {
        expression: clientScript,
        returnByValue: false,
        awaitPromise: false,
      });
      if (evalRes?.exceptionDetails) {
        logError(`[agy-we-live] inject error: ${evalRes.exceptionDetails.text}`);
      }
      const record = { session, scriptId: addRes?.identifier || null, url: target.url };
      attached.set(target.id, record);
      hadAttachedWindow = true;
      missingHostStrikes = 0;
      session.onClose = () => {
        if (attached.get(target.id) === record) attached.delete(target.id);
      };
      log(`[agy-we-live] injected into Antigravity window (${probe.theme} theme, target=${target.id.slice(0, 8)})`);
    } catch (err) {
      logError(`[agy-we-live] attach failed: ${err.message}`);
      session.close();
    }
  };

  const scanAndAttach = async () => {
    if (noCdp || closing) return;
    const found = await discoverActiveCdpPort();
    let pages = [];
    if (found) {
      activeCdpPort = found.port;
      try {
        pages = await listEligiblePages(found.port);
      } catch {
        pages = [];
      }
      for (const p of pages) {
        await attachToTarget(p);
      }
      persistDaemonInfo();
    }

    if (attached.size > 0) {
      hadAttachedWindow = true;
      missingHostStrikes = 0;
    } else if (exitWithHost && hadAttachedWindow) {
      if (!found || pages.length === 0) {
        missingHostStrikes += 1;
        if (missingHostStrikes >= 2) {
          log('[agy-we-live] host window closed; shutting down live layer');
          await close(false);
          if (onTeardown) onTeardown();
          if (!embedded) process.exit(0);
        }
      }
    }
  };

  const persistDaemonInfo = () => {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(daemonFile, JSON.stringify({
      pid: process.pid,
      version: INJECTED_CLIENT_VERSION,
      embedded,
      mediaOrigin: mediaOrigin.origin,
      sessionToken: mediaOrigin.sessionToken,
      controlToken: mediaOrigin.controlToken,
      cdpPort: activeCdpPort,
      startedAt: Date.now(),
    }, null, 2), { encoding: 'utf8', mode: 0o600 });
  };

  persistDaemonInfo();
  if (!noCdp) {
    await scanAndAttach();
  }

  const watchTimer = noCdp ? null : setInterval(() => {
    scanAndAttach().catch(() => {});
  }, 3500);
  if (watchTimer && typeof watchTimer.unref === 'function') watchTimer.unref();

  const close = async (runTeardown = true) => {
    if (closing) return;
    closing = true;
    if (watchTimer) clearInterval(watchTimer);
    rotationManager.stop();

    for (const rec of attached.values()) {
      try {
        if (rec.scriptId) {
          await rec.session.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: rec.scriptId }, 1500).catch(() => {});
        }
        if (runTeardown) {
          await rec.session.send('Runtime.evaluate', { expression: TEARDOWN_EXPR, returnByValue: true }, 2000).catch(() => {});
        }
      } catch {}
      rec.session.close();
    }
    attached.clear();
    await mediaOrigin.close();
    try {
      if (fs.existsSync(daemonFile)) {
        const cur = JSON.parse(fs.readFileSync(daemonFile, 'utf8'));
        if (cur && cur.pid === process.pid) {
          fs.unlinkSync(daemonFile);
        }
      }
    } catch {}
  };

  shutdownFn = async (exitProcess) => {
    await close(true);
    if (onTeardown) onTeardown();
    if (exitProcess && !embedded) process.exit(0);
  };

  return {
    mediaOrigin,
    apiBase,
    controlToken: mediaOrigin.controlToken,
    store,
    inventory,
    attached,
    getCdpPort: () => activeCdpPort,
    close,
  };
}
