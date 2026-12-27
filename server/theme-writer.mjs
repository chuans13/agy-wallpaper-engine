import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const MAX_WALLPAPER_BYTES = 4 * 1024 * 1024;
export const THEME_LABEL = 'Wallpaper Engine Live';
export const DARK_THEME_ID = 'we-live-dark';
export const LIGHT_THEME_ID = 'we-live-light';

const ALLOWED_EXTS = new Set(['webp', 'png', 'jpg', 'jpeg']);

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

function toHexByte(n) {
  return Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
}

export function parseHexColor(input) {
  if (typeof input !== 'string') return null;
  const s = input.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(s)) {
    return {
      r: parseInt(s[0] + s[0], 16),
      g: parseInt(s[1] + s[1], 16),
      b: parseInt(s[2] + s[2], 16),
      a: 1,
    };
  }
  if (/^[0-9a-f]{6}$/i.test(s)) {
    return {
      r: parseInt(s.slice(0, 2), 16),
      g: parseInt(s.slice(2, 4), 16),
      b: parseInt(s.slice(4, 6), 16),
      a: 1,
    };
  }
  if (/^[0-9a-f]{8}$/i.test(s)) {
    return {
      r: parseInt(s.slice(0, 2), 16),
      g: parseInt(s.slice(2, 4), 16),
      b: parseInt(s.slice(4, 6), 16),
      a: parseInt(s.slice(6, 8), 16) / 255,
    };
  }
  return null;
}

export function rgbToHex({ r, g, b }) {
  return `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`;
}

export function rgbaToHex({ r, g, b }, alpha) {
  return `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}${toHexByte(clamp01(alpha) * 255)}`;
}

export function hexToRgb(hex) {
  const c = parseHexColor(hex);
  if (!c) return { r: 99, g: 102, b: 241, a: 1 };
  return c;
}

export function rgbToHsl({ r, g, b }) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (d !== 0) {
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn: h = (gn - bn) / d + (gn < bn ? 6 : 0); break;
      case gn: h = (bn - rn) / d + 2; break;
      case bn: h = (rn - gn) / d + 4; break;
    }
    h /= 6;
  }
  return { h: h * 360, s, l };
}

export function hslToRgb({ h, s, l }) {
  const hn = ((h % 360) + 360) % 360 / 360;
  const sc = clamp01(s);
  const lc = clamp01(l);
  if (sc === 0) {
    const v = Math.round(lc * 255);
    return { r: v, g: v, b: v };
  }
  const q = lc < 0.5 ? lc * (1 + sc) : lc + sc - lc * sc;
  const p = 2 * lc - q;
  const hue2rgb = (t) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return {
    r: Math.round(hue2rgb(hn + 1 / 3) * 255),
    g: Math.round(hue2rgb(hn) * 255),
    b: Math.round(hue2rgb(hn - 1 / 3) * 255),
  };
}

/**
 * Parse Wallpaper Engine schemecolor string ("0.2 0.5 0.9") into "#rrggbb".
 */
export function parseSchemeColor(str) {
  if (typeof str !== 'string') return null;
  const parts = str.trim().split(/\s+/).map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  return rgbToHex({
    r: clamp01(parts[0]) * 255,
    g: clamp01(parts[1]) * 255,
    b: clamp01(parts[2]) * 255,
  });
}

function srgbToLinear(c) {
  const cn = c / 255;
  return cn <= 0.03928 ? cn / 12.92 : Math.pow((cn + 0.055) / 1.055, 2.4);
}

export function relativeLuminance(color) {
  const rgb = typeof color === 'string' ? hexToRgb(color) : color;
  return 0.2126 * srgbToLinear(rgb.r) + 0.7152 * srgbToLinear(rgb.g) + 0.0722 * srgbToLinear(rgb.b);
}

export function compositeOver(fgHex, bgHex) {
  const fg = parseHexColor(fgHex) || { r: 255, g: 255, b: 255, a: 1 };
  const bg = parseHexColor(bgHex) || { r: 0, g: 0, b: 0, a: 1 };
  const a = clamp01(fg.a);
  return rgbToHex({
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
  });
}

export function contrastRatio(fgHex, bgHex) {
  const bgRgb = parseHexColor(bgHex) || { r: 0, g: 0, b: 0, a: 1 };
  const fgEffective = compositeOver(fgHex, rgbToHex(bgRgb));
  const l1 = relativeLuminance(fgEffective);
  const l2 = relativeLuminance(bgRgb);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Adjust HSL lightness of fgHex until contrastRatio(fg, bg) >= minRatio.
 */
export function ensureContrast(fgHex, bgHex, minRatio = 4.5, preferLight = null) {
  const baseFg = rgbToHex(hexToRgb(fgHex));
  const baseBg = rgbToHex(hexToRgb(bgHex));
  if (contrastRatio(baseFg, baseBg) >= minRatio) return baseFg;

  const hsl = rgbToHsl(hexToRgb(baseFg));
  const bgLum = relativeLuminance(baseBg);
  const goLighter = preferLight !== null ? preferLight : bgLum < 0.45;

  for (let i = 1; i <= 40; i += 1) {
    const step = i * 0.025;
    const nextL = goLighter ? Math.min(0.98, hsl.l + step) : Math.max(0.04, hsl.l - step);
    const candidate = rgbToHex(hslToRgb({ h: hsl.h, s: hsl.s, l: nextL }));
    if (contrastRatio(candidate, baseBg) >= minRatio) return candidate;
  }

  // Try opposite direction if first direction couldn't reach minRatio
  for (let i = 1; i <= 40; i += 1) {
    const step = i * 0.025;
    const nextL = !goLighter ? Math.min(0.98, hsl.l + step) : Math.max(0.04, hsl.l - step);
    const candidate = rgbToHex(hslToRgb({ h: hsl.h, s: hsl.s, l: nextL }));
    if (contrastRatio(candidate, baseBg) >= minRatio) return candidate;
  }

  return bgLum < 0.45 ? '#f8fafc' : '#0f172a';
}

function buildWallpapers({ homeAsset, chatAsset, homeOpacity = 0.92, chatOpacity = 0.42, rendering = 'auto' }) {
  const safeRendering = rendering === 'pixelated' ? 'pixelated' : 'auto';
  const wallpapers = {};
  if (homeAsset) {
    wallpapers.home = {
      src: homeAsset,
      rendering: safeRendering,
      opacity: Math.max(0.05, Math.min(1, Number(homeOpacity) || 0.92)),
    };
  }
  if (chatAsset) {
    wallpapers.chat = {
      src: chatAsset,
      rendering: safeRendering,
      opacity: Math.max(0.05, Math.min(1, Number(chatOpacity) || 0.42)),
    };
  }
  return wallpapers;
}

export function buildThemePair(options = {}) {
  const {
    accentHex = '#6366f1',
    homeAsset = null,
    chatAsset = null,
    homeOpacity = 0.92,
    chatOpacity = 0.45,
    glassAlpha = 0.68,
    rendering = 'auto',
  } = options;

  const parsedAccent = parseHexColor(accentHex) ? rgbToHex(hexToRgb(accentHex)) : '#6366f1';
  const accentHsl = rgbToHsl(hexToRgb(parsedAccent));
  const safeGlass = Math.max(0.35, Math.min(0.94, Number(glassAlpha) || 0.68));
  const wallpapers = buildWallpapers({ homeAsset, chatAsset, homeOpacity, chatOpacity, rendering });

  // DARK THEME
  const darkBg = rgbToHex(hslToRgb({ h: accentHsl.h, s: Math.min(0.24, accentHsl.s * 0.45), l: 0.08 }));
  const darkCardRgb = hslToRgb({ h: accentHsl.h, s: Math.min(0.22, accentHsl.s * 0.4), l: 0.13 });
  const darkSidebarRgb = hslToRgb({ h: accentHsl.h, s: Math.min(0.24, accentHsl.s * 0.42), l: 0.10 });
  const darkCardHex = rgbaToHex(darkCardRgb, safeGlass);
  const darkCardComposite = compositeOver(darkCardHex, darkBg);

  const darkPrimary = ensureContrast(
    rgbToHex(hslToRgb({ h: accentHsl.h, s: Math.max(0.55, Math.min(0.88, accentHsl.s || 0.72)), l: 0.60 })),
    darkBg,
    3.2,
    true,
  );
  const darkPrimaryFg = ensureContrast(
    relativeLuminance(darkPrimary) > 0.42 ? '#0b1120' : '#f8fafc',
    darkPrimary,
    4.5,
  );
  const darkFg = ensureContrast(ensureContrast('#e5e9f0', darkBg, 4.5, true), darkCardComposite, 4.5, true);
  const darkCodeFg = ensureContrast(
    ensureContrast(rgbToHex(hslToRgb({ h: (accentHsl.h + 25) % 360, s: 0.72, l: 0.76 })), darkBg, 3.5, true),
    darkCardComposite,
    3.5,
    true,
  );
  const darkLink = ensureContrast(darkPrimary, darkCardComposite, 3.2, true);
  const darkSuccess = ensureContrast('#4ade80', darkCardComposite, 3.2, true);
  const darkWarning = ensureContrast('#fbbf24', darkCardComposite, 3.2, true);
  const darkError = ensureContrast('#f87171', darkCardComposite, 3.2, true);
  const darkComment = ensureContrast('#94a3b8', darkCardComposite, 3.2, true);

  const darkTheme = {
    id: DARK_THEME_ID,
    label: THEME_LABEL,
    mode: 'dark',
    seeds: {
      background: darkBg,
      foreground: darkFg,
      primary: darkPrimary,
      primaryForeground: darkPrimaryFg,
      codeForeground: darkCodeFg,
      sidebar: rgbaToHex(darkSidebarRgb, Math.min(0.92, safeGlass + 0.08)),
      card: darkCardHex,
      homeGlow: rgbaToHex(hexToRgb(darkPrimary), 0.24),
      border: '#ffffff1f',
      cardBorder: '#ffffff26',
      sidebarStrong: rgbaToHex(darkSidebarRgb, 0.94),
      cardStrong: rgbaToHex(darkCardRgb, 0.92),
      borderStrong: '#ffffff3d',
      cardBorderStrong: '#ffffff47',
      link: darkLink,
      success: darkSuccess,
      warning: darkWarning,
      error: darkError,
    },
    syntax: {
      comment: darkComment,
      punctuation: '#cbd5e1',
      property: '#93c5fd',
      deleted: darkError,
      inserted: darkSuccess,
      tag: '#f472b6',
      constant: '#fcd34d',
      number: '#fdba74',
      string: '#86efac',
      attrName: '#c4b5fd',
      builtin: '#67e8f9',
      operator: '#cbd5e1',
      variable: darkFg,
      attrValue: '#86efac',
      keyword: '#c084fc',
      function: '#60a5fa',
      className: '#fde68a',
      regex: '#fda4af',
    },
    wallpapers,
  };

  // LIGHT THEME
  const lightBg = rgbToHex(hslToRgb({ h: accentHsl.h, s: Math.min(0.28, accentHsl.s * 0.3), l: 0.97 }));
  const lightCardRgb = hslToRgb({ h: accentHsl.h, s: Math.min(0.24, accentHsl.s * 0.25), l: 0.99 });
  const lightSidebarRgb = hslToRgb({ h: accentHsl.h, s: Math.min(0.22, accentHsl.s * 0.25), l: 0.95 });
  const lightCardHex = rgbaToHex(lightCardRgb, Math.max(0.62, safeGlass + 0.08));
  const lightCardComposite = compositeOver(lightCardHex, lightBg);

  const lightPrimary = ensureContrast(
    rgbToHex(hslToRgb({ h: accentHsl.h, s: Math.max(0.55, Math.min(0.88, accentHsl.s || 0.72)), l: 0.42 })),
    lightBg,
    3.5,
    false,
  );
  const lightPrimaryFg = ensureContrast(
    relativeLuminance(lightPrimary) > 0.42 ? '#0f172a' : '#ffffff',
    lightPrimary,
    4.5,
  );
  const lightFg = ensureContrast(ensureContrast('#1e293b', lightBg, 4.5, false), lightCardComposite, 4.5, false);
  const lightCodeFg = ensureContrast(
    ensureContrast(rgbToHex(hslToRgb({ h: (accentHsl.h + 25) % 360, s: 0.65, l: 0.34 })), lightBg, 3.5, false),
    lightCardComposite,
    3.5,
    false,
  );
  const lightLink = ensureContrast(lightPrimary, lightCardComposite, 3.5, false);
  const lightSuccess = ensureContrast('#15803d', lightCardComposite, 3.5, false);
  const lightWarning = ensureContrast('#b45309', lightCardComposite, 3.5, false);
  const lightError = ensureContrast('#b91c1c', lightCardComposite, 3.5, false);
  const lightComment = ensureContrast('#64748b', lightCardComposite, 3.2, false);

  const lightTheme = {
    id: LIGHT_THEME_ID,
    label: THEME_LABEL,
    mode: 'light',
    seeds: {
      background: lightBg,
      foreground: lightFg,
      primary: lightPrimary,
      primaryForeground: lightPrimaryFg,
      codeForeground: lightCodeFg,
      sidebar: rgbaToHex(lightSidebarRgb, Math.min(0.95, safeGlass + 0.14)),
      card: lightCardHex,
      homeGlow: rgbaToHex(hexToRgb(lightPrimary), 0.18),
      border: '#0f172a1f',
      cardBorder: '#0f172a24',
      sidebarStrong: rgbaToHex(lightSidebarRgb, 0.96),
      cardStrong: rgbaToHex(lightCardRgb, 0.96),
      borderStrong: '#0f172a40',
      cardBorderStrong: '#0f172a47',
      link: lightLink,
      success: lightSuccess,
      warning: lightWarning,
      error: lightError,
    },
    syntax: {
      comment: lightComment,
      punctuation: '#475569',
      property: '#1d4ed8',
      deleted: lightError,
      inserted: lightSuccess,
      tag: '#be185d',
      constant: '#92400e',
      number: '#c2410c',
      string: '#15803d',
      attrName: '#6d28d9',
      builtin: '#0e7490',
      operator: '#475569',
      variable: lightFg,
      attrValue: '#15803d',
      keyword: '#7e22ce',
      function: '#1d4ed8',
      className: '#a16207',
      regex: '#be123c',
    },
    wallpapers,
  };

  const contrastReport = {
    dark: {
      fgOverBg: Number(contrastRatio(darkTheme.seeds.foreground, darkTheme.seeds.background).toFixed(2)),
      fgOverCard: Number(contrastRatio(darkTheme.seeds.foreground, darkCardComposite).toFixed(2)),
      primaryFgOverPrimary: Number(contrastRatio(darkTheme.seeds.primaryForeground, darkTheme.seeds.primary).toFixed(2)),
      commentOverCard: Number(contrastRatio(darkTheme.syntax.comment, darkCardComposite).toFixed(2)),
      linkOverCard: Number(contrastRatio(darkTheme.seeds.link, darkCardComposite).toFixed(2)),
    },
    light: {
      fgOverBg: Number(contrastRatio(lightTheme.seeds.foreground, lightTheme.seeds.background).toFixed(2)),
      fgOverCard: Number(contrastRatio(lightTheme.seeds.foreground, lightCardComposite).toFixed(2)),
      primaryFgOverPrimary: Number(contrastRatio(lightTheme.seeds.primaryForeground, lightTheme.seeds.primary).toFixed(2)),
      commentOverCard: Number(contrastRatio(lightTheme.syntax.comment, lightCardComposite).toFixed(2)),
      linkOverCard: Number(contrastRatio(lightTheme.seeds.link, lightCardComposite).toFixed(2)),
    },
  };

  return { darkTheme, lightTheme, contrastReport };
}

function atomicWrite(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, filePath);
}

function normalizeExt(ext) {
  const clean = String(ext || 'webp').toLowerCase().replace(/^\./, '');
  if (!ALLOWED_EXTS.has(clean)) {
    throw new Error(`Unsupported wallpaper extension: .${clean} (allowed: webp, png, jpg, jpeg)`);
  }
  return clean;
}

function shortHash(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 8);
}

function cleanupOldAssets(assetsDir, keepNames) {
  if (!fs.existsSync(assetsDir)) return;
  for (const name of fs.readdirSync(assetsDir)) {
    if (keepNames.has(name)) continue;
    if (/^(home|chat)-[0-9a-f]{8}\.(webp|png|jpg|jpeg)$/i.test(name)) {
      try {
        fs.unlinkSync(path.join(assetsDir, name));
      } catch {
        // Ignore cleanup races
      }
    }
  }
}

export function applyWallpaperToTheme(options) {
  const {
    pluginRoot,
    homeBuffer = null,
    chatBuffer = null,
    homeExt = 'webp',
    chatExt = 'webp',
    homeAssetExisting = null,
    chatAssetExisting = null,
    accentHex = '#6366f1',
    homeOpacity = 0.92,
    chatOpacity = 0.45,
    glassAlpha = 0.68,
    rendering = 'auto',
  } = options;

  if (!pluginRoot) throw new Error('pluginRoot is required');
  const assetsDir = path.join(pluginRoot, 'assets');
  const themesDir = path.join(pluginRoot, 'themes');
  fs.mkdirSync(assetsDir, { recursive: true });
  fs.mkdirSync(themesDir, { recursive: true });

  const keepNames = new Set(['logo.svg']);
  let homeAsset = homeAssetExisting || null;
  let chatAsset = chatAssetExisting || null;

  if (homeBuffer) {
    if (homeBuffer.length > MAX_WALLPAPER_BYTES) {
      throw new Error(`Home wallpaper exceeds 4 MiB limit (${(homeBuffer.length / 1024 / 1024).toFixed(2)} MiB)`);
    }
    const ext = normalizeExt(homeExt);
    const filename = `home-${shortHash(homeBuffer)}.${ext}`;
    atomicWrite(path.join(assetsDir, filename), homeBuffer);
    homeAsset = `assets/${filename}`;
    keepNames.add(filename);
  } else if (homeAsset) {
    keepNames.add(path.basename(homeAsset));
  }

  if (chatBuffer) {
    if (chatBuffer.length > MAX_WALLPAPER_BYTES) {
      throw new Error(`Chat wallpaper exceeds 4 MiB limit (${(chatBuffer.length / 1024 / 1024).toFixed(2)} MiB)`);
    }
    const ext = normalizeExt(chatExt);
    const filename = `chat-${shortHash(chatBuffer)}.${ext}`;
    atomicWrite(path.join(assetsDir, filename), chatBuffer);
    chatAsset = `assets/${filename}`;
    keepNames.add(filename);
  } else if (chatAsset) {
    keepNames.add(path.basename(chatAsset));
  }

  const { darkTheme, lightTheme, contrastReport } = buildThemePair({
    accentHex,
    homeAsset,
    chatAsset,
    homeOpacity,
    chatOpacity,
    glassAlpha,
    rendering,
  });

  const darkThemePath = path.join(themesDir, `${DARK_THEME_ID}.json`);
  const lightThemePath = path.join(themesDir, `${LIGHT_THEME_ID}.json`);
  atomicWrite(darkThemePath, JSON.stringify(darkTheme, null, 2) + '\n');
  atomicWrite(lightThemePath, JSON.stringify(lightTheme, null, 2) + '\n');

  cleanupOldAssets(assetsDir, keepNames);

  return {
    darkThemePath,
    lightThemePath,
    homeAsset,
    chatAsset,
    homeBytes: homeBuffer ? homeBuffer.length : null,
    chatBytes: chatBuffer ? chatBuffer.length : null,
    contrastReport,
  };
}
