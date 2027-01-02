export const PRESET_SCHEMA_VERSION = 1;

export const LIMITS = {
  MAX_PROP_TOKENS: 200,
  MAX_PROPS_PER_TOKEN: 64,
  MAX_PROP_KEY_LEN: 64,
  MAX_PROP_VAL_LEN: 512,
  MAX_CUSTOM_COVERS: 500,
  MAX_IMPORTS: 200,
  MAX_SCENE_FAILURES: 200,
  MAX_PLAYLIST_LEN: 500,
  MAX_LIST_LEN: 500,
  MAX_WEB_STORAGE_TOKENS: 100,
  MAX_WEB_STORAGE_KEYS: 100,
  MAX_WEB_STORAGE_VAL_LEN: 4096,
};

export const APPEARANCE_SPEC = {
  homeEnabled: { type: 'boolean', default: true },
  chatEnabled: { type: 'boolean', default: true },
  homeOpacity: { type: 'number', min: 0.1, max: 1, default: 0.92 },
  chatOpacity: { type: 'number', min: 0.1, max: 1, default: 0.45 },
  homeBlur: { type: 'number', min: 0, max: 32, default: 0 },
  chatBlur: { type: 'number', min: 0, max: 32, default: 12 },
  homeScrim: { type: 'number', min: 0, max: 0.9, default: 0.14 },
  chatScrim: { type: 'number', min: 0, max: 0.9, default: 0.50 },
  focalX: { type: 'number', min: 0, max: 1, default: 0.5 },
  focalY: { type: 'number', min: 0, max: 1, default: 0.5 },
  glassAlpha: { type: 'number', min: 0.2, max: 0.98, default: 0.68 },
  rendering: { type: 'enum', values: ['auto', 'pixelated'], default: 'auto' },
  mode: { type: 'enum', values: ['static', 'animated'], default: 'static' },
  autoAccent: { type: 'boolean', default: true },
  accentHex: { type: 'hex', default: '#6366f1' },
  animDurationSec: { type: 'number', min: 1, max: 15, default: 5 },
  animStartSec: { type: 'number', min: 0, max: 3600, default: 0 },
  animFps: { type: 'number', min: 4, max: 30, default: 15 },
  animWidth: { type: 'number', min: 320, max: 1920, default: 1280 },
};

export const LIVE_SPEC = {
  enabled: { type: 'boolean', default: true },
  activeToken: { type: 'nullableToken', default: null, exportable: false },
  fit: { type: 'enum', values: ['cover', 'contain', 'stretch'], default: 'cover' },
  focalY: { type: 'number', min: 0, max: 1, default: 0.5 },
  opacity: { type: 'number', min: 0.1, max: 1, default: 1 },
  brightness: { type: 'number', min: 0.2, max: 2, default: 1 },
  wallpaperBlur: { type: 'number', min: 0, max: 32, default: 0 },
  veilAlpha: { type: 'number', min: 0, max: 0.95, default: 0.34 },
  sidebarDelta: { type: 'number', min: 0, max: 0.6, default: 0.06 },
  cardAlpha: { type: 'number', min: 0.1, max: 1, default: 0.72 },
  glassBlur: { type: 'number', min: 0, max: 32, default: 12 },
  textClarity: { type: 'enum', values: ['off', 'halo', 'strong', 'stroke'], default: 'halo' },
  responseGlass: { type: 'boolean', default: true },
  responseGlassAlpha: { type: 'number', min: 0, max: 1, default: 0.58 },
  textContrast: { type: 'boolean', default: true },
  fps: { type: 'number', min: 5, max: 120, default: 30 },
  renderQuality: { type: 'enum', values: ['native', 'balanced'], default: 'native' },
  antiAliasing: { type: 'enum', values: ['off', 'fxaa'], default: 'off' },
  volume: { type: 'number', min: 0, max: 1, default: 0 },
  scriptTrust: { type: 'enum', values: ['off', 'isolated', 'trusted'], default: 'trusted' },
  parallax: { type: 'boolean', default: true },
  pauseOnHidden: { type: 'boolean', default: true },
  pauseOnBlur: { type: 'boolean', default: false },
  batterySaver: { type: 'boolean', default: true },
  autoCaptureCover: { type: 'boolean', default: true },
  autoStartWithMcp: { type: 'boolean', default: true },
};

export const ROTATION_SPEC = {
  enabled: { type: 'boolean', default: false },
  intervalMinutes: { type: 'number', min: 1, max: 1440, default: 30 },
  shuffle: { type: 'boolean', default: false },
  currentIndex: { type: 'number', min: 0, max: 100000, default: 0, exportable: false },
  lastRotatedAt: { type: 'number', min: 0, max: Number.MAX_SAFE_INTEGER, default: 0, exportable: false },
};

function defaultsFromSpec(spec) {
  const out = {};
  for (const [k, def] of Object.entries(spec)) {
    out[k] = def.default;
  }
  return out;
}

export const DEFAULT_APPEARANCE = Object.freeze(defaultsFromSpec(APPEARANCE_SPEC));
export const DEFAULT_LIVE = Object.freeze(defaultsFromSpec(LIVE_SPEC));
export const DEFAULT_ROTATION = Object.freeze({
  ...defaultsFromSpec(ROTATION_SPEC),
  playlist: [],
});

export const DEFAULT_SETTINGS = Object.freeze({
  customFolders: [],
  favorites: [],
  hidden: [],
  propOverrides: {},
  customCovers: {},
  imports: [],
  appearance: { ...DEFAULT_APPEARANCE },
  live: { ...DEFAULT_LIVE },
  ffmpegPath: '',
  rotation: { ...DEFAULT_ROTATION, playlist: [] },
  activeWallpaper: null,
  sceneLiveFailures: {},
  webStorage: {},
});

const TOKEN_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const HEX_RE = /^#[0-9a-fA-F]{6}$/;

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function normalizeField(value, def) {
  if (def.type === 'boolean') {
    return typeof value === 'boolean' ? value : def.default;
  }
  if (def.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return def.default;
    return Math.min(def.max, Math.max(def.min, value));
  }
  if (def.type === 'enum') {
    return typeof value === 'string' && def.values.includes(value) ? value : def.default;
  }
  if (def.type === 'hex') {
    return typeof value === 'string' && HEX_RE.test(value) ? value.toLowerCase() : def.default;
  }
  if (def.type === 'nullableToken') {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value === 'string' && TOKEN_RE.test(value)) return value;
    return def.default;
  }
  if (def.type === 'string') {
    return typeof value === 'string' ? value : def.default;
  }
  return def.default;
}

function validateFieldStrict(sectionName, key, value, def) {
  const label = `${sectionName}.${key}`;
  if (def.type === 'boolean') {
    if (typeof value !== 'boolean') throw new Error(`Invalid boolean for ${label}`);
    return value;
  }
  if (def.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error(`Invalid number for ${label}`);
    }
    if (value < def.min - 1e-6 || value > def.max + 1e-6) {
      throw new Error(`Value out of range for ${label} (${value} not in [${def.min}, ${def.max}])`);
    }
    return Math.min(def.max, Math.max(def.min, value));
  }
  if (def.type === 'enum') {
    if (typeof value !== 'string' || !def.values.includes(value)) {
      throw new Error(`Invalid value for ${label}: expected one of ${def.values.join(', ')}`);
    }
    return value;
  }
  if (def.type === 'hex') {
    if (typeof value !== 'string' || !HEX_RE.test(value)) {
      throw new Error(`Invalid hex color for ${label}`);
    }
    return value.toLowerCase();
  }
  if (def.type === 'nullableToken') {
    if (value === null || value === '') return null;
    if (typeof value !== 'string' || !TOKEN_RE.test(value)) {
      throw new Error(`Invalid token for ${label}`);
    }
    return value;
  }
  if (def.type === 'string') {
    if (typeof value !== 'string') throw new Error(`Invalid string for ${label}`);
    return value;
  }
  return value;
}

function normalizeSection(rawSection, spec) {
  const src = isPlainObject(rawSection) ? rawSection : {};
  const out = {};
  for (const [k, def] of Object.entries(spec)) {
    out[k] = src[k] !== undefined ? normalizeField(src[k], def) : def.default;
  }
  return out;
}

function validateSectionPatchStrict(sectionName, rawSection, spec) {
  if (!isPlainObject(rawSection)) {
    throw new Error(`Section "${sectionName}" must be a plain object`);
  }
  const out = {};
  for (const [k, v] of Object.entries(rawSection)) {
    if (v === undefined) continue;
    const def = spec[k];
    if (!def) continue; // Tolerate unknown legacy keys (dropped on merge/load)
    out[k] = validateFieldStrict(sectionName, k, v, def);
  }
  return out;
}

export function validatePropValues(values) {
  if (!isPlainObject(values)) {
    throw new Error('Property values must be a plain object');
  }
  const entries = Object.entries(values);
  if (entries.length > LIMITS.MAX_PROPS_PER_TOKEN) {
    throw new Error(`Too many properties (${entries.length} > ${LIMITS.MAX_PROPS_PER_TOKEN})`);
  }
  const out = {};
  for (const [k, v] of entries) {
    if (k.length === 0 || k.length > LIMITS.MAX_PROP_KEY_LEN) {
      throw new Error(`Invalid property key length: ${k.slice(0, 32)}`);
    }
    if (typeof v === 'boolean') {
      out[k] = v;
    } else if (typeof v === 'number') {
      if (!Number.isFinite(v)) throw new Error(`Non-finite number for property "${k}"`);
      out[k] = v;
    } else if (typeof v === 'string') {
      if (v.length > LIMITS.MAX_PROP_VAL_LEN) {
        throw new Error(`Property "${k}" value exceeds ${LIMITS.MAX_PROP_VAL_LEN} chars`);
      }
      out[k] = v;
    } else if (v === null) {
      out[k] = null;
    } else {
      throw new Error(`Unsupported value type for property "${k}": ${typeof v}`);
    }
  }
  return out;
}

function normalizePropOverrides(raw) {
  if (!isPlainObject(raw)) return {};
  const out = {};
  let tokenCount = 0;
  for (const [token, map] of Object.entries(raw)) {
    if (tokenCount >= LIMITS.MAX_PROP_TOKENS) break;
    if (!TOKEN_RE.test(token) || !isPlainObject(map)) continue;
    const cleaned = {};
    let count = 0;
    for (const [k, v] of Object.entries(map)) {
      if (count >= LIMITS.MAX_PROPS_PER_TOKEN) break;
      if (!k || k.length > LIMITS.MAX_PROP_KEY_LEN) continue;
      if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) {
        cleaned[k] = v;
        count += 1;
      } else if (typeof v === 'string' && v.length <= LIMITS.MAX_PROP_VAL_LEN) {
        cleaned[k] = v;
        count += 1;
      }
    }
    if (count > 0) {
      out[token] = cleaned;
      tokenCount += 1;
    }
  }
  return out;
}

function normalizeStringMap(raw, maxEntries) {
  if (!isPlainObject(raw)) return {};
  const out = {};
  let n = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (n >= maxEntries) break;
    if (!TOKEN_RE.test(k) || typeof v !== 'string') continue;
    out[k] = v;
    n += 1;
  }
  return out;
}

function normalizeSceneFailures(raw) {
  if (!isPlainObject(raw)) return {};
  const out = {};
  const entries = Object.entries(raw)
    .filter(([k, v]) => TOKEN_RE.test(k) && isPlainObject(v))
    .sort((a, b) => (Number(b[1].at) || 0) - (Number(a[1].at) || 0))
    .slice(0, LIMITS.MAX_SCENE_FAILURES);
  for (const [k, v] of entries) {
    out[k] = {
      reason: String(v.reason || 'render error').slice(0, 200),
      at: Number.isFinite(v.at) ? v.at : 0,
    };
  }
  return out;
}

export function validateWebStorageMap(raw) {
  if (!isPlainObject(raw)) {
    throw new Error('webStorage must be a plain object');
  }
  const tokens = Object.entries(raw);
  if (tokens.length > LIMITS.MAX_WEB_STORAGE_TOKENS) {
    throw new Error(`Too many webStorage tokens (${tokens.length} > ${LIMITS.MAX_WEB_STORAGE_TOKENS})`);
  }
  const out = {};
  for (const [tok, kv] of tokens) {
    if (!TOKEN_RE.test(tok) || !isPlainObject(kv)) {
      throw new Error(`Invalid webStorage entry for token "${tok}"`);
    }
    const keys = Object.entries(kv);
    if (keys.length > LIMITS.MAX_WEB_STORAGE_KEYS) {
      throw new Error(`Too many webStorage keys for "${tok}" (${keys.length} > ${LIMITS.MAX_WEB_STORAGE_KEYS})`);
    }
    const cleaned = {};
    for (const [k, v] of keys) {
      if (!k || k.length > 128) throw new Error(`Invalid webStorage key length for "${tok}"`);
      if (typeof v !== 'string') throw new Error(`webStorage value for "${k}" must be a string`);
      if (v.length > LIMITS.MAX_WEB_STORAGE_VAL_LEN) {
        throw new Error(`webStorage value for "${k}" exceeds ${LIMITS.MAX_WEB_STORAGE_VAL_LEN} chars`);
      }
      cleaned[k] = v;
    }
    out[tok] = cleaned;
  }
  return out;
}

function normalizeWebStorage(raw) {
  if (!isPlainObject(raw)) return {};
  const out = {};
  let tc = 0;
  for (const [tok, kv] of Object.entries(raw)) {
    if (tc >= LIMITS.MAX_WEB_STORAGE_TOKENS) break;
    if (!TOKEN_RE.test(tok) || !isPlainObject(kv)) continue;
    const cleaned = {};
    let kc = 0;
    for (const [k, v] of Object.entries(kv)) {
      if (kc >= LIMITS.MAX_WEB_STORAGE_KEYS) break;
      if (!k || k.length > 128 || typeof v !== 'string' || v.length > LIMITS.MAX_WEB_STORAGE_VAL_LEN) continue;
      cleaned[k] = v;
      kc += 1;
    }
    if (kc > 0) {
      out[tok] = cleaned;
      tc += 1;
    }
  }
  return out;
}

function normalizeStringArray(raw, maxLen = LIMITS.MAX_LIST_LEN) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const v of raw) {
    if (typeof v !== 'string' || !v || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
    if (out.length >= maxLen) break;
  }
  return out;
}

function normalizeImports(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((v) => isPlainObject(v) && typeof v.filePath === 'string' && typeof v.token === 'string' && TOKEN_RE.test(v.token))
    .slice(0, LIMITS.MAX_IMPORTS)
    .map((v) => ({
      token: v.token,
      title: String(v.title || 'Imported Wallpaper').slice(0, 80),
      filePath: v.filePath,
      addedAt: Number.isFinite(v.addedAt) ? v.addedAt : 0,
    }));
}

export function normalizeSettings(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const rotation = normalizeSection(src.rotation, ROTATION_SPEC);
  rotation.playlist = normalizeStringArray(src.rotation?.playlist, LIMITS.MAX_PLAYLIST_LEN);

  return {
    customFolders: normalizeStringArray(src.customFolders, 100),
    favorites: normalizeStringArray(src.favorites, LIMITS.MAX_LIST_LEN),
    hidden: normalizeStringArray(src.hidden, LIMITS.MAX_LIST_LEN),
    propOverrides: normalizePropOverrides(src.propOverrides),
    customCovers: normalizeStringMap(src.customCovers, LIMITS.MAX_CUSTOM_COVERS),
    imports: normalizeImports(src.imports),
    appearance: normalizeSection(src.appearance, APPEARANCE_SPEC),
    live: normalizeSection(src.live, LIVE_SPEC),
    ffmpegPath: typeof src.ffmpegPath === 'string' ? src.ffmpegPath : '',
    rotation,
    activeWallpaper: isPlainObject(src.activeWallpaper) ? { ...src.activeWallpaper } : null,
    sceneLiveFailures: normalizeSceneFailures(src.sceneLiveFailures),
    webStorage: normalizeWebStorage(src.webStorage),
  };
}

export function validateSettingsPatch(patch) {
  if (!isPlainObject(patch)) {
    throw new Error('Settings patch must be a plain object');
  }
  const out = {};

  if (patch.customFolders !== undefined) {
    if (!Array.isArray(patch.customFolders) || patch.customFolders.some((v) => typeof v !== 'string')) {
      throw new Error('customFolders must be an array of strings');
    }
    out.customFolders = normalizeStringArray(patch.customFolders, 100);
  }
  if (patch.favorites !== undefined) {
    if (!Array.isArray(patch.favorites) || patch.favorites.some((v) => typeof v !== 'string')) {
      throw new Error('favorites must be an array of strings');
    }
    out.favorites = normalizeStringArray(patch.favorites, LIMITS.MAX_LIST_LEN);
  }
  if (patch.hidden !== undefined) {
    if (!Array.isArray(patch.hidden) || patch.hidden.some((v) => typeof v !== 'string')) {
      throw new Error('hidden must be an array of strings');
    }
    out.hidden = normalizeStringArray(patch.hidden, LIMITS.MAX_LIST_LEN);
  }
  if (patch.ffmpegPath !== undefined) {
    if (typeof patch.ffmpegPath !== 'string') throw new Error('ffmpegPath must be a string');
    out.ffmpegPath = patch.ffmpegPath;
  }
  if (patch.appearance !== undefined) {
    out.appearance = validateSectionPatchStrict('appearance', patch.appearance, APPEARANCE_SPEC);
  }
  if (patch.live !== undefined) {
    out.live = validateSectionPatchStrict('live', patch.live, LIVE_SPEC);
  }
  if (patch.rotation !== undefined) {
    const rot = validateSectionPatchStrict('rotation', patch.rotation, ROTATION_SPEC);
    if (patch.rotation.playlist !== undefined) {
      if (!Array.isArray(patch.rotation.playlist) || patch.rotation.playlist.some((v) => typeof v !== 'string')) {
        throw new Error('rotation.playlist must be an array of strings');
      }
      if (patch.rotation.playlist.length > LIMITS.MAX_PLAYLIST_LEN) {
        throw new Error(`rotation.playlist exceeds ${LIMITS.MAX_PLAYLIST_LEN} entries`);
      }
      rot.playlist = normalizeStringArray(patch.rotation.playlist, LIMITS.MAX_PLAYLIST_LEN);
    }
    out.rotation = rot;
  }
  if (patch.propOverrides !== undefined) {
    if (!isPlainObject(patch.propOverrides)) throw new Error('propOverrides must be a plain object');
    const entries = Object.entries(patch.propOverrides);
    if (entries.length > LIMITS.MAX_PROP_TOKENS) {
      throw new Error(`propOverrides exceeds ${LIMITS.MAX_PROP_TOKENS} tokens`);
    }
    const cleaned = {};
    for (const [tok, vals] of entries) {
      if (!TOKEN_RE.test(tok)) throw new Error(`Invalid propOverrides token "${tok}"`);
      cleaned[tok] = validatePropValues(vals);
    }
    out.propOverrides = cleaned;
  }
  if (patch.customCovers !== undefined) {
    if (!isPlainObject(patch.customCovers)) throw new Error('customCovers must be a plain object');
    out.customCovers = normalizeStringMap(patch.customCovers, LIMITS.MAX_CUSTOM_COVERS);
  }
  if (patch.imports !== undefined) {
    if (!Array.isArray(patch.imports)) throw new Error('imports must be an array');
    out.imports = normalizeImports(patch.imports);
  }
  if (patch.activeWallpaper !== undefined) {
    if (patch.activeWallpaper !== null && !isPlainObject(patch.activeWallpaper)) {
      throw new Error('activeWallpaper must be an object or null');
    }
    out.activeWallpaper = patch.activeWallpaper ? { ...patch.activeWallpaper } : null;
  }
  if (patch.sceneLiveFailures !== undefined) {
    if (!isPlainObject(patch.sceneLiveFailures)) throw new Error('sceneLiveFailures must be a plain object');
    out.sceneLiveFailures = normalizeSceneFailures(patch.sceneLiveFailures);
  }
  if (patch.webStorage !== undefined) {
    out.webStorage = validateWebStorageMap(patch.webStorage);
  }

  return out;
}

export function extractPresetSnapshot(settings) {
  const norm = normalizeSettings(settings);
  const live = {};
  for (const [k, def] of Object.entries(LIVE_SPEC)) {
    if (def.exportable === false) continue;
    live[k] = norm.live[k];
  }
  return {
    schemaVersion: PRESET_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    appearance: { ...norm.appearance },
    live,
    rotation: {
      enabled: norm.rotation.enabled,
      intervalMinutes: norm.rotation.intervalMinutes,
      shuffle: norm.rotation.shuffle,
      playlist: [...norm.rotation.playlist],
    },
  };
}

export function parsePresetSnapshot(raw) {
  if (!isPlainObject(raw)) {
    return { ok: false, error: '预设文件必须是 JSON 对象' };
  }
  const warnings = [];
  if (raw.schemaVersion !== undefined && raw.schemaVersion !== PRESET_SCHEMA_VERSION) {
    return {
      ok: false,
      error: `不支持的预设版本 schemaVersion=${String(raw.schemaVersion)}（当前支持 ${PRESET_SCHEMA_VERSION}）`,
    };
  }
  if (raw.schemaVersion === undefined) {
    warnings.push('检测到旧版无版本号预设，已按兼容模式解析');
  }

  const candidate = {};
  if (raw.appearance !== undefined) candidate.appearance = raw.appearance;
  if (raw.live !== undefined && isPlainObject(raw.live)) {
    const cleanLive = { ...raw.live };
    for (const [k, def] of Object.entries(LIVE_SPEC)) {
      if (def.exportable === false && k in cleanLive) {
        delete cleanLive[k];
        warnings.push(`已忽略机器相关字段 live.${k}`);
      }
    }
    candidate.live = cleanLive;
  } else if (raw.live !== undefined) {
    return { ok: false, error: '预设中的 live 字段必须是对象' };
  }

  if (raw.rotation !== undefined && isPlainObject(raw.rotation)) {
    const cleanRot = { ...raw.rotation };
    for (const [k, def] of Object.entries(ROTATION_SPEC)) {
      if (def.exportable === false && k in cleanRot) {
        delete cleanRot[k];
      }
    }
    candidate.rotation = cleanRot;
  } else if (raw.rotation !== undefined) {
    return { ok: false, error: '预设中的 rotation 字段必须是对象' };
  }

  for (const ignored of ['customFolders', 'imports', 'ffmpegPath', 'activeWallpaper', 'customCovers', 'sceneLiveFailures', 'webStorage']) {
    if (ignored in raw) warnings.push(`已忽略机器相关字段 ${ignored}`);
  }

  if (Object.keys(candidate).length === 0) {
    return { ok: false, error: '预设中不包含有效的 appearance / live / rotation 配置' };
  }

  try {
    const patch = validateSettingsPatch(candidate);
    return { ok: true, patch, warnings };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
