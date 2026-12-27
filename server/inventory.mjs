import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  discoverSteamRoots,
  discoverWallpaperEngineLocations,
  getWindowsDesktopWallpaper,
  readWeSelectedWallpapers,
} from './discovery.mjs';

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp']);
const VIDEO_EXTS = new Set(['.mp4', '.webm', '.mov', '.mkv', '.m4v']);
const PREVIEW_NAMES = ['preview.jpg', 'preview.jpeg', 'preview.png', 'preview.webp', 'preview.gif'];
const MAX_CUSTOM_SCAN_DEPTH = 4;

function makeToken(realPath) {
  const key = process.platform === 'win32' ? realPath.toLowerCase() : realPath;
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 16);
}

function safeRealpath(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
}

function normalizePathKey(p) {
  const norm = path.normalize(p);
  return process.platform === 'win32' ? norm.toLowerCase() : norm;
}

function isInsideDir(candidate, rootDir) {
  const c = normalizePathKey(candidate);
  const r = normalizePathKey(rootDir);
  if (c === r) return true;
  const prefix = r.endsWith(path.sep) ? r : r + path.sep;
  return c.startsWith(prefix);
}

function parseProjectJson(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    const data = JSON.parse(raw);
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

function normalizeType(rawType, mainFile) {
  const t = String(rawType || '').trim().toLowerCase();
  if (t === 'application' || t === 'app') return 'application';
  if (t === 'scene') return 'scene';
  if (t === 'video') return 'video';
  if (t === 'web') return 'web';
  if (t === 'preset') return 'preset';
  if (t === 'picture' || t === 'image') return 'picture';

  const ext = path.extname(String(mainFile || '')).toLowerCase();
  if (ext === '.pkg' || ext === '.json') return 'scene';
  if (VIDEO_EXTS.has(ext)) return 'video';
  if (ext === '.html' || ext === '.htm') return 'web';
  if (IMAGE_EXTS.has(ext)) return 'picture';
  return 'scene';
}

function findPreviewFile(dir, declaredPreview, fallbackFile, type) {
  if (declaredPreview && typeof declaredPreview === 'string') {
    const p = path.join(dir, declaredPreview);
    if (fs.existsSync(p) && fs.statSync(p).isFile()) return declaredPreview;
  }
  for (const name of PREVIEW_NAMES) {
    const p = path.join(dir, name);
    if (fs.existsSync(p) && fs.statSync(p).isFile()) return name;
  }
  if (type === 'picture' && fallbackFile) {
    const p = path.join(dir, fallbackFile);
    if (fs.existsSync(p) && fs.statSync(p).isFile()) return fallbackFile;
  }
  return null;
}

function extractWorkshopId(dirPath, source) {
  if (source !== 'workshop') return null;
  const base = path.basename(dirPath);
  return /^\d+$/.test(base) ? base : null;
}

function sanitizeProperties(rawProps) {
  if (!rawProps || typeof rawProps !== 'object') return {};
  const result = {};
  for (const [key, def] of Object.entries(rawProps)) {
    if (!def || typeof def !== 'object') continue;
    const type = String(def.type || '').toLowerCase();
    const entry = {
      key,
      type: type || 'textinput',
      text: typeof def.text === 'string' ? def.text : key,
      value: def.value,
      order: typeof def.order === 'number' ? def.order : 9999,
      condition: typeof def.condition === 'string' ? def.condition : undefined,
    };
    if (typeof def.min === 'number') entry.min = def.min;
    if (typeof def.max === 'number') entry.max = def.max;
    if (typeof def.step === 'number') entry.step = def.step;
    if (typeof def.precision === 'number') entry.precision = def.precision;
    if (Array.isArray(def.options)) {
      entry.options = def.options
        .filter((o) => o && typeof o === 'object')
        .map((o) => ({
          label: String(o.label ?? o.value ?? ''),
          value: o.value,
        }));
    }
    result[key] = entry;
  }
  return result;
}

export class WallpaperInventory {
  constructor(options = {}) {
    this.options = options;
    this.itemsByToken = new Map();
    this.tokensByRealDir = new Map();
    this.tokensByRealFile = new Map();
    this.locations = null;
    this.lastScannedAt = 0;
  }

  scan(settings = {}) {
    const customFolders = Array.isArray(settings.customFolders) ? settings.customFolders : [];
    const imports = Array.isArray(settings.imports) ? settings.imports : [];
    const steamRoots = this.options.steamRoots || discoverSteamRoots(this.options.discoveryOptions);
    const locations = discoverWallpaperEngineLocations(steamRoots);
    this.locations = locations;

    this.itemsByToken.clear();
    this.tokensByRealDir.clear();
    this.tokensByRealFile.clear();

    for (const dir of locations.workshopDirs) {
      this._scanContainerDir(dir, 'workshop', 1);
    }
    for (const dir of locations.defaultProjectDirs) {
      this._scanContainerDir(dir, 'default', 2);
    }
    for (const dir of locations.myProjectDirs) {
      this._scanContainerDir(dir, 'myprojects', 2);
    }
    for (const dir of customFolders) {
      if (typeof dir === 'string' && fs.existsSync(dir)) {
        this._scanCustomDir(dir, 0);
      }
    }
    for (const imp of imports) {
      if (imp && typeof imp.filePath === 'string' && fs.existsSync(imp.filePath)) {
        this._addStandaloneFile(imp.filePath, 'local', imp.title, imp.token);
      }
    }

    this.lastScannedAt = Date.now();
    return this.locations;
  }

  _registerItem(item) {
    if (this.itemsByToken.has(item.token)) return;
    this.itemsByToken.set(item.token, item);
    if (item.realDir) {
      this.tokensByRealDir.set(normalizePathKey(item.realDir), item.token);
    }
    if (item.realEntryFile) {
      this.tokensByRealFile.set(normalizePathKey(item.realEntryFile), item.token);
    }
  }

  _addProjectDir(dirPath, source) {
    const projectPath = path.join(dirPath, 'project.json');
    if (!fs.existsSync(projectPath)) return false;
    const project = parseProjectJson(projectPath);
    if (!project) return false;

    const realDir = safeRealpath(dirPath);
    if (!realDir) return false;

    const declaredFile = typeof project.file === 'string' ? project.file.trim() : '';
    const type = normalizeType(project.type, declaredFile);
    if (type === 'application') return true; // Recognized but intentionally excluded

    let sceneEntryType = null;
    let sceneEntryFile = null;
    let entryFile = declaredFile || null;
    let pkgBytes = 0;

    if (type === 'scene') {
      const pkgPath = path.join(realDir, 'scene.pkg');
      if (fs.existsSync(pkgPath) && fs.statSync(pkgPath).isFile()) {
        sceneEntryType = 'pkg';
        sceneEntryFile = 'scene.pkg';
        entryFile = 'scene.pkg';
        try { pkgBytes = fs.statSync(pkgPath).size; } catch { pkgBytes = 0; }
      } else {
        sceneEntryType = 'loose';
        sceneEntryFile = declaredFile || 'scene.json';
        entryFile = sceneEntryFile;
      }
    } else if (type === 'web') {
      entryFile = declaredFile || 'index.html';
    } else if (type === 'video' || type === 'picture') {
      entryFile = declaredFile || null;
    }

    const previewFile = findPreviewFile(realDir, project.preview, entryFile, type);
    const realEntryFile = entryFile ? safeRealpath(path.join(realDir, entryFile)) : null;
    const token = makeToken(realDir);
    const tags = Array.isArray(project.tags)
      ? project.tags.filter((t) => typeof t === 'string').slice(0, 12)
      : [];

    this._registerItem({
      token,
      title: typeof project.title === 'string' && project.title.trim()
        ? project.title.trim()
        : path.basename(realDir),
      type,
      source,
      workshopId: extractWorkshopId(realDir, source),
      contentRating: typeof project.contentrating === 'string' ? project.contentrating : 'Everyone',
      tags,
      schemeColor: typeof project.schemecolor === 'string' ? project.schemecolor.trim() : null,
      hasPreview: Boolean(previewFile),
      previewFile,
      entryFile,
      sceneEntryType,
      sceneEntryFile,
      pkgBytes,
      hasProperties: Boolean(project.general?.properties && Object.keys(project.general.properties).length > 0),
      properties: sanitizeProperties(project.general?.properties),
      rawProject: project,
      realDir,
      realEntryFile,
      isStandalone: false,
    });
    return true;
  }

  _addStandaloneFile(filePath, source, overrideTitle, overrideToken) {
    const realFile = safeRealpath(filePath);
    if (!realFile) return;
    let stat;
    try {
      stat = fs.statSync(realFile);
    } catch {
      return;
    }
    if (!stat.isFile()) return;

    const ext = path.extname(realFile).toLowerCase();
    const isVideo = VIDEO_EXTS.has(ext);
    const isImage = IMAGE_EXTS.has(ext);
    if (!isVideo && !isImage) return;

    const realDir = path.dirname(realFile);
    const baseName = path.basename(realFile);
    const token = overrideToken || makeToken(realFile);
    this._registerItem({
      token,
      title: (typeof overrideTitle === 'string' && overrideTitle.trim())
        ? overrideTitle.trim()
        : path.basename(realFile, ext),
      type: isVideo ? 'video' : 'picture',
      source,
      workshopId: null,
      contentRating: 'Everyone',
      tags: ['local'],
      schemeColor: null,
      hasPreview: isImage,
      previewFile: isImage ? baseName : null,
      entryFile: baseName,
      sceneEntryType: null,
      sceneEntryFile: null,
      hasProperties: false,
      properties: {},
      rawProject: null,
      realDir,
      realEntryFile: realFile,
      isStandalone: true,
    });
  }

  _scanContainerDir(containerDir, source, maxDepth, depth = 0) {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = fs.readdirSync(containerDir, { withFileTypes: true });
    } catch {
      return;
    }
    if (depth > 0 && entries.some((e) => e.isFile() && e.name.toLowerCase() === 'project.json')) {
      this._addProjectDir(containerDir, source);
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const full = path.join(containerDir, entry.name);
      if (fs.existsSync(path.join(full, 'project.json'))) {
        this._addProjectDir(full, source);
      } else if (depth + 1 <= maxDepth) {
        this._scanContainerDir(full, source, maxDepth, depth + 1);
      }
    }
  }

  _scanCustomDir(dir, depth) {
    if (depth > MAX_CUSTOM_SCAN_DEPTH) return;
    if (this._addProjectDir(dir, 'custom')) return;

    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.')) continue;
        this._scanCustomDir(full, depth + 1);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (IMAGE_EXTS.has(ext) || VIDEO_EXTS.has(ext)) {
          this._addStandaloneFile(full, 'custom');
        }
      }
    }
  }

  getItem(token) {
    return this.itemsByToken.get(token) || null;
  }

  toPublicItem(item, settings = {}) {
    const favorites = new Set(Array.isArray(settings.favorites) ? settings.favorites : []);
    const hidden = new Set(Array.isArray(settings.hidden) ? settings.hidden : []);
    const customCovers = settings.customCovers && typeof settings.customCovers === 'object'
      ? settings.customCovers
      : {};
    return {
      token: item.token,
      title: item.title,
      type: item.type,
      source: item.source,
      workshopId: item.workshopId,
      contentRating: item.contentRating,
      tags: item.tags,
      schemeColor: item.schemeColor,
      hasPreview: item.hasPreview || Boolean(customCovers[item.token]),
      hasCustomCover: Boolean(customCovers[item.token]),
      sceneEntryType: item.sceneEntryType,
      sceneEntryFile: item.sceneEntryFile,
      pkgBytes: item.pkgBytes || 0,
      entryFile: item.entryFile,
      hasProperties: item.hasProperties,
      favorite: favorites.has(item.token),
      hidden: hidden.has(item.token),
    };
  }

  list(query = {}, settings = {}) {
    const {
      search = '',
      type = 'all',
      includeHidden = false,
      onlyFavorites = false,
      offset = 0,
      limit = 200,
    } = query;

    const favorites = new Set(Array.isArray(settings.favorites) ? settings.favorites : []);
    const hidden = new Set(Array.isArray(settings.hidden) ? settings.hidden : []);
    const q = String(search || '').trim().toLowerCase();

    const items = [];
    for (const item of this.itemsByToken.values()) {
      const isHidden = hidden.has(item.token);
      if (isHidden && !includeHidden) continue;
      const isFav = favorites.has(item.token);
      if (onlyFavorites && !isFav) continue;
      if (type && type !== 'all') {
        if (type === 'favorites' && !isFav) continue;
        else if (type === 'local' && item.source !== 'local' && item.source !== 'custom') continue;
        else if (type !== 'favorites' && type !== 'local' && item.type !== type) continue;
      }
      if (q) {
        const hay = [
          item.title,
          item.workshopId || '',
          item.type,
          ...item.tags,
        ].join(' ').toLowerCase();
        if (!hay.includes(q)) continue;
      }
      items.push(this.toPublicItem(item, settings));
    }

    items.sort((a, b) => {
      if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
      return a.title.localeCompare(b.title);
    });

    const total = items.length;
    const safeOffset = Math.max(0, Number(offset) || 0);
    const safeLimit = Math.max(1, Math.min(500, Number(limit) || 200));
    const counts = {
      all: this.itemsByToken.size,
      scene: 0,
      video: 0,
      web: 0,
      picture: 0,
      favorites: 0,
    };
    for (const item of this.itemsByToken.values()) {
      if (counts[item.type] !== undefined) counts[item.type] += 1;
      if (favorites.has(item.token)) counts.favorites += 1;
    }

    return {
      total,
      offset: safeOffset,
      limit: safeLimit,
      counts,
      items: items.slice(safeOffset, safeOffset + safeLimit),
    };
  }

  /**
   * Resolve a relative path safely inside an item's realDir.
   * Rejects null bytes, absolute paths, '..' traversal, and symlink escapes.
   */
  resolveSafePath(token, relPath) {
    const item = this.getItem(token);
    if (!item || !item.realDir) return null;
    if (typeof relPath !== 'string' || !relPath || relPath.includes('\0')) return null;

    const cleaned = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!cleaned || path.isAbsolute(relPath)) return null;

    const segments = cleaned.split('/');
    if (segments.some((s) => s === '..')) return null;

    const candidate = path.resolve(item.realDir, ...segments);
    if (!isInsideDir(candidate, item.realDir)) return null;

    const realCandidate = safeRealpath(candidate);
    if (!realCandidate || !isInsideDir(realCandidate, item.realDir)) return null;

    // For standalone imported files, only allow reading that exact file
    if (item.isStandalone && normalizePathKey(realCandidate) !== normalizePathKey(item.realEntryFile)) {
      return null;
    }

    try {
      const stat = fs.statSync(realCandidate);
      if (!stat.isFile()) return null;
      return realCandidate;
    } catch {
      return null;
    }
  }

  matchDesktopMonitors(monitors) {
    const matched = [];
    for (const m of monitors) {
      const realFile = safeRealpath(m.file);
      const realDir = safeRealpath(m.dir);
      let token = null;
      if (realFile && this.tokensByRealFile.has(normalizePathKey(realFile))) {
        token = this.tokensByRealFile.get(normalizePathKey(realFile));
      } else if (realDir && this.tokensByRealDir.has(normalizePathKey(realDir))) {
        token = this.tokensByRealDir.get(normalizePathKey(realDir));
      }
      const item = token ? this.getItem(token) : null;
      matched.push({
        monitor: m.monitor,
        token,
        matched: Boolean(item),
        item: item ? this.toPublicItem(item) : null,
      });
    }
    return matched;
  }

  syncCurrentDesktop(settings = {}) {
    const configPath = this.locations?.configPath || null;
    const we = readWeSelectedWallpapers(configPath);
    const monitors = this.matchDesktopMonitors(we.monitors).map((m) => ({
      ...m,
      item: m.token ? this.toPublicItem(this.getItem(m.token), settings) : null,
    }));
    const windowsFallback = getWindowsDesktopWallpaper();
    return {
      source: monitors.length > 0 ? 'wallpaper_engine' : (windowsFallback ? 'windows_desktop' : 'none'),
      weConfigFound: Boolean(configPath),
      userKey: we.userKey,
      monitors,
      hasWindowsFallback: Boolean(windowsFallback),
      windowsFallbackPath: windowsFallback,
    };
  }
}

export { isInsideDir, makeToken };
