import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { isInsideDir } from './inventory.mjs';
import { SCENE_LIVE_HTML, SCENE_LIVE_RENDERER_JS } from './scene-live-assets.mjs';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.cjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.pkg': 'application/octet-stream',
  '.mdl': 'application/octet-stream',
  '.tex': 'application/octet-stream',
};

export const CONTROL_HEADER = 'x-agy-we-control';

const MAX_BAKED_UPLOAD_BYTES = 4 * 1024 * 1024;
const MAX_MEDIA_UPLOAD_BYTES = 50 * 1024 * 1024;
const MAX_DIAG_BODY_BYTES = 4096;
const UPLOAD_TTL_MS = 10 * 60 * 1000;

function getMimeType(filePath) {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

function makeEtag(stat) {
  return `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
}

function isAllowedControlOrigin(origin) {
  if (!origin) return true;
  if (origin === 'null') return true;
  if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)) return true;
  if (/^(app|vscode-webview|file):/i.test(origin)) return true;
  return false;
}

function setMediaCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Range, If-None-Match');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges, ETag');
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

function setControlCorsHeaders(req, res) {
  const origin = req.headers.origin;
  if (origin && isAllowedControlOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-AGY-WE-Control');
  res.setHeader('Access-Control-Max-Age', '600');
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

function verifyControlToken(req, expectedToken) {
  const provided = req.headers[CONTROL_HEADER];
  if (typeof provided !== 'string' || provided.length !== expectedToken.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(provided, 'utf8'), Buffer.from(expectedToken, 'utf8'));
  } catch {
    return false;
  }
}

function safeResolveUnderRoot(rootDir, relPath) {
  if (!rootDir || !relPath || relPath.includes('\0')) return null;
  let decoded;
  try {
    decoded = decodeURIComponent(relPath);
  } catch {
    return null;
  }
  const cleaned = decoded.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleaned || path.isAbsolute(decoded)) return null;
  if (cleaned.split('/').some((seg) => seg === '..')) return null;
  const candidate = path.resolve(rootDir, cleaned);
  if (!isInsideDir(candidate, rootDir)) return null;
  try {
    const realRoot = fs.realpathSync(rootDir);
    const realCandidate = fs.realpathSync(candidate);
    if (!isInsideDir(realCandidate, realRoot)) return null;
    if (!fs.statSync(realCandidate).isFile()) return null;
    return realCandidate;
  } catch {
    return null;
  }
}

/**
 * Inject Wallpaper Engine API shim into web wallpaper HTML and add crossorigin="anonymous"
 * on relative <img>/<video> tags so WebGL texImage2D does not taint canvases.
 */
export function injectWebWallpaperShim(html) {
  if (typeof html !== 'string') return '';
  const shim = `<script data-agy-we-shim="1">
(function () {
  if (window.__agyWeShimInstalled) return;
  window.__agyWeShimInstalled = true;
  var listeners = [];
  var audioListeners = [];
  var paused = false;
  var targetFps = 60;
  var lastRafAt = 0;
  var origRaf = window.requestAnimationFrame.bind(window);
  var pendingRaf = [];
  var rafScheduled = false;
  function postWeb(payload) {
    try {
      window.parent && window.parent.postMessage(Object.assign({ __agyWeWeb: 1 }, payload), '*');
    } catch (e) {}
  }
  function pumpRaf(now) {
    rafScheduled = false;
    if (paused) return;
    var minInterval = targetFps >= 60 ? 0 : (1000 / Math.max(5, targetFps));
    if (minInterval > 0 && now - lastRafAt < minInterval - 1) {
      rafScheduled = true;
      origRaf(pumpRaf);
      return;
    }
    lastRafAt = now;
    var list = pendingRaf.splice(0, pendingRaf.length);
    for (var i = 0; i < list.length; i++) {
      try { list[i](now); } catch (e) {}
    }
  }
  window.requestAnimationFrame = function (cb) {
    if (!paused && targetFps >= 60 && pendingRaf.length === 0) return origRaf(cb);
    pendingRaf.push(cb);
    if (!paused && !rafScheduled) {
      rafScheduled = true;
      origRaf(pumpRaf);
    }
    return pendingRaf.length;
  };
  function flushRaf() {
    if (pendingRaf.length > 0 && !rafScheduled) {
      rafScheduled = true;
      origRaf(pumpRaf);
    }
  }
  // Controlled storage shim for sandboxed iframes (allow-scripts without allow-same-origin)
  var memStorageData = Object.create(null);
  function installStorageShim() {
    var api = {
      getItem: function (k) { k = String(k); return Object.prototype.hasOwnProperty.call(memStorageData, k) ? memStorageData[k] : null; },
      setItem: function (k, v) { k = String(k); v = String(v); memStorageData[k] = v; postWeb({ type: 'we:storage:set', key: k, value: v }); },
      removeItem: function (k) { k = String(k); delete memStorageData[k]; postWeb({ type: 'we:storage:remove', key: k }); },
      clear: function () { memStorageData = Object.create(null); postWeb({ type: 'we:storage:clear' }); },
      key: function (i) { var keys = Object.keys(memStorageData); return keys[i] !== undefined ? keys[i] : null; },
      get length() { return Object.keys(memStorageData).length; }
    };
    try { Object.defineProperty(window, 'localStorage', { configurable: true, get: function () { return api; } }); } catch (e) {}
  }
  var needsStorageShim = false;
  try {
    var _ls = window.localStorage;
    var _tk = '__agy_we_probe__';
    _ls.setItem(_tk, '1');
    _ls.removeItem(_tk);
  } catch (e) {
    needsStorageShim = true;
    installStorageShim();
  }
  Object.defineProperty(window, 'wallpaperPropertyListener', {
    configurable: true,
    get: function () { return listeners[0] || {}; },
    set: function (v) { if (v && typeof v === 'object') listeners.push(v); }
  });
  window.wallpaperRegisterAudioListener = function (cb) {
    if (typeof cb === 'function') audioListeners.push(cb);
  };
  window.wallpaperRequestRandomFileForProperty = function () {};
  window.addEventListener('message', function (ev) {
    var msg = ev && ev.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'we:properties' && msg.properties) {
      for (var i = 0; i < listeners.length; i++) {
        try { if (typeof listeners[i].applyUserProperties === 'function') listeners[i].applyUserProperties(msg.properties); } catch (e) {}
      }
    } else if (msg.type === 'we:pause') {
      paused = Boolean(msg.paused);
      for (var j = 0; j < listeners.length; j++) {
        try { if (typeof listeners[j].setPaused === 'function') listeners[j].setPaused(paused); } catch (e) {}
      }
      if (!paused) flushRaf();
    } else if (msg.type === 'we:general' && msg.settings) {
      if (typeof msg.settings.fps === 'number' && isFinite(msg.settings.fps)) {
        targetFps = Math.max(5, Math.min(120, msg.settings.fps));
      }
      for (var k = 0; k < listeners.length; k++) {
        try { if (typeof listeners[k].applyGeneralProperties === 'function') listeners[k].applyGeneralProperties(msg.settings); } catch (e) {}
      }
    } else if (msg.type === 'we:storage:init' && msg.data && typeof msg.data === 'object' && needsStorageShim) {
      memStorageData = Object.create(null);
      var sk = Object.keys(msg.data);
      for (var m = 0; m < sk.length; m++) {
        memStorageData[sk[m]] = String(msg.data[sk[m]]);
      }
    }
  });
  postWeb({ type: 'we:ready' });
})();
</script>`;

  // Add crossorigin="anonymous" to relative <img> and <video> tags lacking crossorigin
  const patched = html.replace(/<(img|video)\b([^>]*)>/gi, (full, tag, attrs) => {
    if (/\bcrossorigin\b/i.test(attrs)) return full;
    if (/\bsrc\s*=\s*["'](?:https?:|data:|blob:|\/\/)/i.test(attrs)) return full;
    return `<${tag} crossorigin="anonymous"${attrs}>`;
  });

  if (/<head[^>]*>/i.test(patched)) {
    return patched.replace(/<head[^>]*>/i, (m) => `${m}\n${shim}`);
  }
  return `${shim}\n${patched}`;
}

function serveFile(req, res, filePath, options = {}) {
  let stat;
  try {
    stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
  } catch {
    res.writeHead(404);
    res.end('Not found');
    return;
  }

  const etag = makeEtag(stat);
  const contentType = options.contentType || getMimeType(filePath);
  res.setHeader('Content-Type', contentType);
  res.setHeader('ETag', etag);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', options.cacheControl || 'private, max-age=300');

  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304);
    res.end();
    return;
  }

  const rangeHeader = req.headers.range;
  if (rangeHeader && typeof rangeHeader === 'string' && rangeHeader.startsWith('bytes=')) {
    const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
    if (match) {
      let start = match[1] ? Number(match[1]) : 0;
      let end = match[2] ? Number(match[2]) : stat.size - 1;
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
        res.end();
        return;
      }
      if (!match[1] && match[2]) {
        // Suffix range: bytes=-N
        const suffix = Number(match[2]);
        start = Math.max(0, stat.size - suffix);
        end = stat.size - 1;
      }
      if (end >= stat.size) end = stat.size - 1;
      if (start > end || start >= stat.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
        res.end();
        return;
      }
      const chunkLen = end - start + 1;
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Content-Length': String(chunkLen),
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      fs.createReadStream(filePath, { start, end }).pipe(res);
      return;
    }
  }

  res.writeHead(200, { 'Content-Length': String(stat.size) });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(filePath).pipe(res);
}

export async function createMediaOrigin(options) {
  const {
    inventory,
    store,
    engineDir,
    dataDir,
    desktopFallbackGetter = () => null,
    apiHandler = null,
    onDiag = null,
  } = options;

  const sessionToken = crypto.randomBytes(32).toString('hex');
  const controlToken = crypto.randomBytes(32).toString('hex');
  const uploads = new Map();

  const pruneUploads = () => {
    const now = Date.now();
    for (const [id, entry] of uploads.entries()) {
      if (now - entry.createdAt > UPLOAD_TTL_MS) uploads.delete(id);
    }
  };

  let expectedHost = '';

  const server = http.createServer((req, res) => {
    // DNS rebinding guard: require exact 127.0.0.1:<port> Host header
    if (!expectedHost || req.headers.host !== expectedHost) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden: invalid Host header');
      return;
    }

    const parsedUrl = new URL(req.url || '/', `http://${expectedHost}`);
    const pathname = parsedUrl.pathname;
    const prefix = `/${sessionToken}/`;
    const rest = pathname.startsWith(prefix) ? pathname.slice(prefix.length) : '';
    const isControlRoute = rest.startsWith('api/') || rest === 'upload';

    if (isControlRoute) setControlCorsHeaders(req, res);
    else setMediaCorsHeaders(res);

    if (req.method === 'OPTIONS') {
      if (isControlRoute && !isAllowedControlOrigin(req.headers.origin)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden: disallowed origin');
        return;
      }
      res.writeHead(204);
      res.end();
      return;
    }

    if (!pathname.startsWith(prefix)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden: invalid session token');
      return;
    }

    // Non-control diagnostic sink for scene-live renderer (cannot mutate state or read data)
    if (rest === 'diag' && req.method === 'POST') {
      const chunks = [];
      let total = 0;
      let aborted = false;
      req.on('data', (c) => {
        if (aborted) return;
        total += c.length;
        if (total > MAX_DIAG_BODY_BYTES) {
          aborted = true;
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Diag payload too large' }));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        if (aborted) return;
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
          if (typeof onDiag === 'function') {
            onDiag({
              token: String(body.token || '').slice(0, 64),
              level: String(body.level || 'info').slice(0, 16),
              message: String(body.message || '').slice(0, 300),
            });
          }
        } catch {}
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
      });
      return;
    }

    if (isControlRoute) {
      if (!isAllowedControlOrigin(req.headers.origin)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Forbidden: disallowed origin' }));
        return;
      }
      if (!verifyControlToken(req, controlToken)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Forbidden: invalid control token' }));
        return;
      }
    }

    // Optional JSON Control API (/<sid>/api/*) for standalone CDP live mode
    if (rest.startsWith('api/') && typeof apiHandler === 'function') {
      Promise.resolve(apiHandler(req, res, rest.slice('api/'.length), parsedUrl)).catch((err) => {
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: err?.message || String(err) }));
        }
      });
      return;
    }

    // POST /<sid>/upload?kind=baked|media
    if (rest === 'upload' && req.method === 'POST') {
      pruneUploads();
      const kind = parsedUrl.searchParams.get('kind') === 'media' ? 'media' : 'baked';
      const maxBytes = kind === 'media' ? MAX_MEDIA_UPLOAD_BYTES : MAX_BAKED_UPLOAD_BYTES;
      const contentType = String(req.headers['content-type'] || 'application/octet-stream');
      const chunks = [];
      let total = 0;
      let aborted = false;

      req.on('data', (chunk) => {
        if (aborted) return;
        total += chunk.length;
        if (total > maxBytes) {
          aborted = true;
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: `Upload exceeds ${Math.round(maxBytes / 1024 / 1024)} MiB limit` }));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });

      req.on('end', () => {
        if (aborted) return;
        const buffer = Buffer.concat(chunks);
        const uploadId = crypto.randomBytes(16).toString('hex');
        uploads.set(uploadId, {
          buffer,
          size: buffer.length,
          contentType,
          kind,
          createdAt: Date.now(),
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ uploadId, size: buffer.length, contentType }));
      });
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405);
      res.end('Method not allowed');
      return;
    }

    // GET /<sid>/desktop-fallback
    if (rest === 'desktop-fallback') {
      const filePath = desktopFallbackGetter();
      if (!filePath || !fs.existsSync(filePath)) {
        res.writeHead(404);
        res.end('No desktop fallback wallpaper');
        return;
      }
      serveFile(req, res, filePath, { contentType: 'image/jpeg', cacheControl: 'no-cache' });
      return;
    }

    // GET /<sid>/scene-live/index.html & renderer.js
    if (rest === 'scene-live/index.html' || rest === 'scene-live/') {
      const buf = Buffer.from(SCENE_LIVE_HTML, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': String(buf.length),
        'Cache-Control': 'no-cache',
      });
      if (req.method === 'HEAD') { res.end(); return; }
      res.end(buf);
      return;
    }
    if (rest === 'scene-live/renderer.js') {
      const buf = Buffer.from(SCENE_LIVE_RENDERER_JS, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Content-Length': String(buf.length),
        'Cache-Control': 'no-cache',
      });
      if (req.method === 'HEAD') { res.end(); return; }
      res.end(buf);
      return;
    }

    // GET /<sid>/engine/*
    if (rest.startsWith('engine/')) {
      const rel = rest.slice('engine/'.length);
      const filePath = safeResolveUnderRoot(engineDir, rel);
      if (!filePath) {
        res.writeHead(404);
        res.end('Engine file not found');
        return;
      }
      serveFile(req, res, filePath, { cacheControl: 'public, max-age=3600' });
      return;
    }

    // GET /<sid>/preview/<token>
    if (rest.startsWith('preview/')) {
      const token = rest.slice('preview/'.length).split('/')[0];
      const coverPath = store?.getCustomCoverPath?.(token);
      if (coverPath) {
        serveFile(req, res, coverPath, { cacheControl: 'no-cache' });
        return;
      }
      const liveFramePath = store?.getLiveFramePath?.(token);
      if (liveFramePath) {
        serveFile(req, res, liveFramePath, { cacheControl: 'no-cache' });
        return;
      }
      const item = inventory.getItem(token);
      if (!item || !item.previewFile) {
        res.writeHead(404);
        res.end('Preview not found');
        return;
      }
      const filePath = inventory.resolveSafePath(token, item.previewFile);
      if (!filePath) {
        res.writeHead(404);
        res.end('Preview missing');
        return;
      }
      serveFile(req, res, filePath);
      return;
    }

    // GET /<sid>/media/<token>[?fallback=mp4|tex]
    if (rest.startsWith('media/')) {
      const token = rest.slice('media/'.length).split('/')[0];
      const fallbackKind = parsedUrl.searchParams.get('fallback');
      if (fallbackKind === 'mp4') {
        const extractedDir = path.join(dataDir, 'extracted');
        for (const ext of ['.mp4', '.webm']) {
          const fp = path.join(extractedDir, `${token}${ext}`);
          if (fs.existsSync(fp)) {
            serveFile(req, res, fp);
            return;
          }
        }
        res.writeHead(404);
        res.end('Extracted video not found');
        return;
      }
      if (fallbackKind === 'gpu') {
        const liveFramePath = store?.getLiveFramePath?.(token);
        if (liveFramePath) {
          serveFile(req, res, liveFramePath, { cacheControl: 'no-cache' });
          return;
        }
        res.writeHead(404);
        res.end('Captured GPU frame not found');
        return;
      }
      if (fallbackKind === 'tex') {
        const extractedDir = path.join(dataDir, 'extracted');
        for (const ext of ['.jpg', '.png', '.webp']) {
          const fp = path.join(extractedDir, `${token}-tex${ext}`);
          if (fs.existsSync(fp)) {
            serveFile(req, res, fp, { cacheControl: 'private, max-age=300' });
            return;
          }
        }
        res.writeHead(404);
        res.end('Extracted tex image not found');
        return;
      }
      const item = inventory.getItem(token);
      if (!item || !item.entryFile) {
        res.writeHead(404);
        res.end('Media item not found');
        return;
      }
      const filePath = inventory.resolveSafePath(token, item.entryFile);
      if (!filePath) {
        res.writeHead(404);
        res.end('Media file missing');
        return;
      }
      serveFile(req, res, filePath);
      return;
    }

    // GET /<sid>/scene-files/<token>/*
    if (rest.startsWith('scene-files/')) {
      const tail = rest.slice('scene-files/'.length);
      const slashIdx = tail.indexOf('/');
      if (slashIdx === -1) {
        res.writeHead(400);
        res.end('Missing relative scene path');
        return;
      }
      const token = tail.slice(0, slashIdx);
      let rel;
      try {
        rel = decodeURIComponent(tail.slice(slashIdx + 1));
      } catch {
        res.writeHead(400);
        res.end('Bad encoding');
        return;
      }
      const filePath = inventory.resolveSafePath(token, rel);
      if (!filePath) {
        res.writeHead(404);
        res.end('Scene file not found');
        return;
      }
      serveFile(req, res, filePath);
      return;
    }

    // GET /<sid>/web-files/<token>/*
    if (rest.startsWith('web-files/')) {
      const tail = rest.slice('web-files/'.length);
      const slashIdx = tail.indexOf('/');
      if (slashIdx === -1) {
        res.writeHead(400);
        res.end('Missing relative web path');
        return;
      }
      const token = tail.slice(0, slashIdx);
      let rel;
      try {
        rel = decodeURIComponent(tail.slice(slashIdx + 1));
      } catch {
        res.writeHead(400);
        res.end('Bad encoding');
        return;
      }
      const filePath = inventory.resolveSafePath(token, rel);
      if (!filePath) {
        res.writeHead(404);
        res.end('Web file not found');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      if (ext === '.html' || ext === '.htm') {
        try {
          const rawHtml = fs.readFileSync(filePath, 'utf8');
          const injected = injectWebWallpaperShim(rawHtml);
          const buf = Buffer.from(injected, 'utf8');
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Length': String(buf.length),
            'Cache-Control': 'no-cache',
          });
          if (req.method === 'HEAD') {
            res.end();
            return;
          }
          res.end(buf);
        } catch {
          res.writeHead(500);
          res.end('Failed to serve web HTML');
        }
        return;
      }
      serveFile(req, res, filePath);
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  expectedHost = `127.0.0.1:${port}`;
  const origin = `http://${expectedHost}`;

  return {
    origin,
    port,
    sessionToken,
    controlToken,
    consumeUpload(uploadId) {
      pruneUploads();
      const entry = uploads.get(uploadId) || null;
      if (entry) uploads.delete(uploadId);
      return entry;
    },
    peekUpload(uploadId) {
      pruneUploads();
      return uploads.get(uploadId) || null;
    },
    close() {
      return new Promise((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}
