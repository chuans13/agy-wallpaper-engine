import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_APPEARANCE,
  DEFAULT_LIVE,
  DEFAULT_ROTATION,
  DEFAULT_SETTINGS,
  LIMITS,
  normalizeSettings,
  validatePropValues,
  validateSettingsPatch,
} from './settings-schema.mjs';

export { DEFAULT_APPEARANCE, DEFAULT_LIVE, DEFAULT_ROTATION, DEFAULT_SETTINGS };

const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));
const LOCK_STALE_MS = 10_000;
const LOCK_TIMEOUT_MS = 2_500;
const LOCK_RETRY_MS = 5;
const RENAME_RETRIES = 5;
const RENAME_RETRY_MS = 15;
const TOKEN_RE = /^[a-zA-Z0-9_-]{1,128}$/;

function sleepSync(ms) {
  Atomics.wait(SLEEP_BUF, 0, 0, ms);
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function withFileLock(lockPath, fn) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let fd = null;
  while (fd === null) {
    try {
      fd = fs.openSync(lockPath, 'wx');
    } catch (err) {
      if (err && err.code === 'EEXIST') {
        try {
          const stat = fs.statSync(lockPath);
          if (Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
            try { fs.unlinkSync(lockPath); } catch {}
            continue;
          }
        } catch {
          continue;
        }
        if (Date.now() >= deadline) {
          throw new Error(`Timed out waiting for settings lock: ${lockPath}`);
        }
        sleepSync(LOCK_RETRY_MS);
        continue;
      }
      throw err;
    }
  }
  try {
    return fn();
  } finally {
    try { fs.closeSync(fd); } catch {}
    try { fs.unlinkSync(lockPath); } catch {}
  }
}

function renameWithRetry(tmpPath, destPath) {
  let lastErr = null;
  for (let i = 0; i < RENAME_RETRIES; i += 1) {
    try {
      fs.renameSync(tmpPath, destPath);
      return;
    } catch (err) {
      lastErr = err;
      const code = err && err.code;
      if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') {
        sleepSync(RENAME_RETRY_MS);
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

function atomicWriteRaw(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, content, 'utf8');
  try {
    renameWithRetry(tmp, filePath);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch {}
    throw err;
  }
}

function atomicWriteJsonWithBackup(filePath, backupPath, data) {
  if (fs.existsSync(filePath)) {
    try {
      const existing = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(existing);
      if (isPlainObject(parsed)) {
        atomicWriteRaw(backupPath, existing);
      }
    } catch {
      // Do not overwrite a good backup with corrupt data
    }
  }
  atomicWriteRaw(filePath, JSON.stringify(data, null, 2) + '\n');
}

function mergeValidatedPatch(current, patch) {
  return normalizeSettings({
    ...current,
    ...patch,
    appearance: patch.appearance ? { ...current.appearance, ...patch.appearance } : current.appearance,
    live: patch.live ? { ...current.live, ...patch.live } : current.live,
    rotation: patch.rotation ? { ...current.rotation, ...patch.rotation } : current.rotation,
    propOverrides: patch.propOverrides !== undefined ? patch.propOverrides : current.propOverrides,
    customCovers: patch.customCovers !== undefined ? patch.customCovers : current.customCovers,
    sceneLiveFailures: patch.sceneLiveFailures !== undefined ? patch.sceneLiveFailures : current.sceneLiveFailures,
    webStorage: patch.webStorage !== undefined ? patch.webStorage : current.webStorage,
  });
}

function sanitizeToken(token) {
  const safe = String(token || '').replace(/[^a-zA-Z0-9_-]/g, '');
  return TOKEN_RE.test(safe) ? safe : '';
}

export class PluginStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.settingsPath = path.join(dataDir, 'settings.json');
    this.backupPath = path.join(dataDir, 'settings.json.bak');
    this.lockPath = path.join(dataDir, 'settings.json.lock');
    this.coversDir = path.join(dataDir, 'covers');
    this.importsDir = path.join(dataDir, 'imports');
    this.bakedCacheDir = path.join(dataDir, 'baked-cache');
    this.extractedDir = path.join(dataDir, 'extracted');
    this.liveFramesDir = path.join(dataDir, 'live-frames');
    this.tmpDir = path.join(dataDir, 'tmp');
    this._lastMtimeMs = -1;
    this._lastSize = -1;
    this.recoveredFromBackup = false;
    this.settings = normalizeSettings(null);
    this.load();
  }

  _updateFileStamp() {
    try {
      const stat = fs.statSync(this.settingsPath);
      this._lastMtimeMs = stat.mtimeMs;
      this._lastSize = stat.size;
    } catch {
      this._lastMtimeMs = -1;
      this._lastSize = -1;
    }
  }

  _readLatestUnlocked() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.recoveredFromBackup = false;
    if (!fs.existsSync(this.settingsPath)) {
      if (fs.existsSync(this.backupPath)) {
        const bak = this._tryReadJsonObject(this.backupPath);
        if (bak) {
          this.recoveredFromBackup = true;
          process.stderr.write('[agy-wallpaper-engine] settings.json missing; recovered from .bak\n');
          return normalizeSettings(bak);
        }
      }
      return normalizeSettings(null);
    }

    const primary = this._tryReadJsonObject(this.settingsPath);
    if (primary) {
      return normalizeSettings(primary);
    }

    const bak = this._tryReadJsonObject(this.backupPath);
    if (bak) {
      this.recoveredFromBackup = true;
      process.stderr.write('[agy-wallpaper-engine] settings.json corrupt; recovered from .bak\n');
      return normalizeSettings(bak);
    }

    return normalizeSettings(null);
  }

  _tryReadJsonObject(filePath) {
    if (!fs.existsSync(filePath)) return null;
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      return isPlainObject(raw) ? raw : null;
    } catch {
      return null;
    }
  }

  load() {
    this.settings = this._readLatestUnlocked();
    this._updateFileStamp();
    return this.settings;
  }

  get() {
    try {
      const stat = fs.statSync(this.settingsPath);
      if (stat.mtimeMs !== this._lastMtimeMs || stat.size !== this._lastSize) {
        this.settings = this._readLatestUnlocked();
        this._lastMtimeMs = stat.mtimeMs;
        this._lastSize = stat.size;
      }
    } catch {
      if (this._lastMtimeMs !== -1) {
        this.settings = this._readLatestUnlocked();
        this._lastMtimeMs = -1;
        this._lastSize = -1;
      }
    }
    return this.settings;
  }

  update(mutatorFn) {
    return withFileLock(this.lockPath, () => {
      const current = this._readLatestUnlocked();
      const patch = mutatorFn(current);
      if (!patch || (typeof patch === 'object' && Object.keys(patch).length === 0)) {
        this.settings = current;
        this._updateFileStamp();
        return current;
      }
      const validated = validateSettingsPatch(patch);
      const next = mergeValidatedPatch(current, validated);
      atomicWriteJsonWithBackup(this.settingsPath, this.backupPath, next);
      this.settings = next;
      this._updateFileStamp();
      return next;
    });
  }

  save(patch = {}) {
    validateSettingsPatch(patch);
    return this.update(() => patch);
  }

  getProps(token) {
    return this.get().propOverrides[token] || {};
  }

  saveProps(token, values) {
    const safeToken = sanitizeToken(token);
    if (!safeToken) throw new Error('Invalid wallpaper token');
    const cleanValues = validatePropValues(values);
    const updated = this.update((current) => {
      const existing = current.propOverrides[safeToken] || {};
      const merged = validatePropValues({ ...existing, ...cleanValues });
      return {
        propOverrides: {
          ...current.propOverrides,
          [safeToken]: merged,
        },
      };
    });
    return updated.propOverrides[safeToken] || {};
  }

  getWebStorage(token) {
    const safeToken = sanitizeToken(token);
    if (!safeToken) return {};
    return { ...(this.get().webStorage[safeToken] || {}) };
  }

  updateWebStorage(token, { op, key, value } = {}) {
    const safeToken = sanitizeToken(token);
    if (!safeToken) throw new Error('Invalid wallpaper token');
    const updated = this.update((current) => {
      const all = { ...current.webStorage };
      const curMap = { ...(all[safeToken] || {}) };
      if (op === 'clear') {
        delete all[safeToken];
        return { webStorage: all };
      }
      if (typeof key !== 'string' || !key || key.length > 128) {
        throw new Error('Invalid webStorage key');
      }
      if (op === 'remove') {
        delete curMap[key];
      } else if (op === 'set') {
        const strVal = String(value ?? '');
        if (strVal.length > LIMITS.MAX_WEB_STORAGE_VAL_LEN) {
          throw new Error(`webStorage value exceeds ${LIMITS.MAX_WEB_STORAGE_VAL_LEN} chars`);
        }
        curMap[key] = strVal;
      } else {
        throw new Error(`Unsupported webStorage op: ${String(op)}`);
      }
      if (Object.keys(curMap).length === 0) delete all[safeToken];
      else all[safeToken] = curMap;
      return { webStorage: all };
    });
    return { ...(updated.webStorage[safeToken] || {}) };
  }

  setSceneFailure(token, reason) {
    const safeToken = sanitizeToken(token);
    if (!safeToken) return this.get().sceneLiveFailures;
    const updated = this.update((current) => ({
      sceneLiveFailures: {
        ...current.sceneLiveFailures,
        [safeToken]: { reason: String(reason || 'render error').slice(0, 200), at: Date.now() },
      },
    }));
    return updated.sceneLiveFailures;
  }

  clearSceneFailure(token) {
    const updated = this.update((current) => {
      if (!token) return { sceneLiveFailures: {} };
      const safeToken = sanitizeToken(token);
      const next = { ...current.sceneLiveFailures };
      delete next[safeToken];
      return { sceneLiveFailures: next };
    });
    return updated.sceneLiveFailures;
  }

  saveCustomCover(token, buffer, ext = 'webp') {
    const safeToken = sanitizeToken(token);
    if (!safeToken) throw new Error('Invalid wallpaper token');
    const safeExt = String(ext).toLowerCase().replace(/[^a-z0-9]/g, '') || 'webp';
    fs.mkdirSync(this.coversDir, { recursive: true });
    const filePath = path.join(this.coversDir, `${safeToken}.${safeExt}`);
    fs.writeFileSync(filePath, buffer);
    this.update((current) => ({
      customCovers: {
        ...current.customCovers,
        [safeToken]: filePath,
      },
    }));
    return filePath;
  }

  getCustomCoverPath(token) {
    const p = this.get().customCovers[token];
    if (p && fs.existsSync(p)) return p;
    return null;
  }

  saveLiveFrame(token, buffer, ext = 'webp') {
    const safeToken = sanitizeToken(token);
    if (!safeToken) throw new Error('Invalid wallpaper token');
    const safeExt = ['webp', 'png', 'jpg', 'jpeg'].includes(String(ext).toLowerCase())
      ? (String(ext).toLowerCase() === 'jpeg' ? 'jpg' : String(ext).toLowerCase())
      : 'webp';
    fs.mkdirSync(this.liveFramesDir, { recursive: true });
    for (const oldExt of ['webp', 'png', 'jpg']) {
      if (oldExt === safeExt) continue;
      const oldPath = path.join(this.liveFramesDir, `${safeToken}.${oldExt}`);
      if (fs.existsSync(oldPath)) {
        try { fs.unlinkSync(oldPath); } catch {}
      }
    }
    const filePath = path.join(this.liveFramesDir, `${safeToken}.${safeExt}`);
    fs.writeFileSync(filePath, buffer);
    return filePath;
  }

  getLiveFramePath(token) {
    const safeToken = sanitizeToken(token);
    if (!safeToken) return null;
    for (const ext of ['webp', 'png', 'jpg']) {
      const fp = path.join(this.liveFramesDir, `${safeToken}.${ext}`);
      if (fs.existsSync(fp)) return fp;
    }
    return null;
  }

  clearLiveFrame(token) {
    const safeToken = sanitizeToken(token);
    if (!safeToken) return false;
    let removed = false;
    for (const ext of ['webp', 'png', 'jpg']) {
      const fp = path.join(this.liveFramesDir, `${safeToken}.${ext}`);
      if (fs.existsSync(fp)) {
        try {
          fs.unlinkSync(fp);
          removed = true;
        } catch {}
      }
    }
    return removed;
  }

  saveImportedMedia(title, buffer, ext = 'png') {
    const safeExt = String(ext).toLowerCase().replace(/[^a-z0-9]/g, '') || 'png';
    const token = 'local_' + crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 12);
    fs.mkdirSync(this.importsDir, { recursive: true });
    const filePath = path.join(this.importsDir, `${token}.${safeExt}`);
    fs.writeFileSync(filePath, buffer);
    const entry = {
      token,
      title: String(title || 'Imported Wallpaper').slice(0, 80),
      filePath,
      addedAt: Date.now(),
    };
    this.update((current) => ({
      imports: [entry, ...current.imports.filter((i) => i.token !== token)],
    }));
    return entry;
  }

  saveBakedCache(token, { homeBuffer, chatBuffer, homeExt = 'webp', chatExt = 'webp', accentHex }) {
    const safeToken = sanitizeToken(token);
    if (!safeToken) return;
    const dir = path.join(this.bakedCacheDir, safeToken);
    fs.mkdirSync(dir, { recursive: true });
    const meta = { accentHex, homeExt, chatExt, updatedAt: Date.now() };
    if (homeBuffer) fs.writeFileSync(path.join(dir, `home.${homeExt}`), homeBuffer);
    if (chatBuffer) fs.writeFileSync(path.join(dir, `chat.${chatExt}`), chatBuffer);
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta));
  }

  loadBakedCache(token) {
    const safeToken = sanitizeToken(token);
    if (!safeToken) return null;
    const dir = path.join(this.bakedCacheDir, safeToken);
    const metaPath = path.join(dir, 'meta.json');
    if (!fs.existsSync(metaPath)) return null;
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      const homePath = path.join(dir, `home.${meta.homeExt || 'webp'}`);
      const chatPath = path.join(dir, `chat.${meta.chatExt || 'webp'}`);
      return {
        accentHex: meta.accentHex || '#6366f1',
        homeExt: meta.homeExt || 'webp',
        chatExt: meta.chatExt || 'webp',
        homeBuffer: fs.existsSync(homePath) ? fs.readFileSync(homePath) : null,
        chatBuffer: fs.existsSync(chatPath) ? fs.readFileSync(chatPath) : null,
      };
    } catch {
      return null;
    }
  }

  pruneStaleCaches(opts = {}) {
    const {
      now = Date.now(),
      maxAgeMs = 30 * 24 * 3600 * 1000,
      tmpMaxAgeMs = 24 * 3600 * 1000,
      maxBakedEntries = 40,
      maxExtractedEntries = 60,
      maxLiveFrames = 80,
    } = opts;

    const settings = this.get();
    const protectedTokens = new Set();
    if (settings.activeWallpaper?.token) protectedTokens.add(settings.activeWallpaper.token);
    if (settings.live?.activeToken) protectedTokens.add(settings.live.activeToken);
    for (const t of settings.rotation?.playlist || []) protectedTokens.add(t);
    for (const t of settings.favorites || []) protectedTokens.add(t);
    for (const t of Object.keys(settings.customCovers || {})) protectedTokens.add(t);

    let removedTmp = 0;
    let removedBaked = 0;
    let removedExtracted = 0;
    let removedLiveFrames = 0;

    // Stale atomic tmp files in dataDir (> 1h)
    try {
      for (const entry of fs.readdirSync(this.dataDir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        if (entry.name.startsWith('settings.json.') && entry.name.endsWith('.tmp')) {
          const fp = path.join(this.dataDir, entry.name);
          const stat = fs.statSync(fp);
          if (now - stat.mtimeMs > 3600 * 1000) {
            fs.unlinkSync(fp);
            removedTmp += 1;
          }
        }
      }
    } catch {}

    // tmp/ directory files
    if (fs.existsSync(this.tmpDir)) {
      try {
        for (const entry of fs.readdirSync(this.tmpDir, { withFileTypes: true })) {
          const fp = path.join(this.tmpDir, entry.name);
          const stat = fs.statSync(fp);
          if (now - stat.mtimeMs > tmpMaxAgeMs) {
            fs.rmSync(fp, { recursive: true, force: true });
            removedTmp += 1;
          }
        }
      } catch {}
    }

    const pruneDirEntries = (dirPath, maxEntries, extractTokenFn) => {
      if (!fs.existsSync(dirPath)) return 0;
      let removed = 0;
      const entries = [];
      for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
        const fp = path.join(dirPath, entry.name);
        let stat;
        try { stat = fs.statSync(fp); } catch { continue; }
        const token = extractTokenFn(entry.name);
        entries.push({ fp, name: entry.name, token, mtimeMs: stat.mtimeMs, isProtected: token ? protectedTokens.has(token) : false });
      }
      entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
      let kept = 0;
      for (const e of entries) {
        if (e.isProtected) {
          kept += 1;
          continue;
        }
        const tooOld = now - e.mtimeMs > maxAgeMs;
        const overCap = kept >= maxEntries;
        if (tooOld || overCap) {
          try {
            fs.rmSync(e.fp, { recursive: true, force: true });
            removed += 1;
          } catch {}
        } else {
          kept += 1;
        }
      }
      return removed;
    };

    removedBaked = pruneDirEntries(this.bakedCacheDir, maxBakedEntries, (name) => name);
    removedExtracted = pruneDirEntries(this.extractedDir, maxExtractedEntries, (name) => name.replace(/-tex\.[a-z0-9]+$/i, '').replace(/\.[a-z0-9]+$/i, ''));
    removedLiveFrames = pruneDirEntries(this.liveFramesDir, maxLiveFrames, (name) => name.replace(/\.[a-z0-9]+$/i, ''));

    return { removedTmp, removedBaked, removedExtracted, removedLiveFrames };
  }
}
