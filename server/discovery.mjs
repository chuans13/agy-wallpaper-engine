import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/**
 * Extract Steam library paths from libraryfolders.vdf (and legacy config.vdf format).
 * Handles escaped backslashes and forward slashes.
 */
export function parseVdfLibraryPaths(text) {
  if (typeof text !== 'string' || !text.trim()) return [];
  const results = new Set();
  const pathRegex = /"path"\s+"([^"]+)"/gi;
  let match;
  while ((match = pathRegex.exec(text)) !== null) {
    const raw = match[1].replace(/\\\\/g, '\\').trim();
    if (raw) results.add(path.normalize(raw));
  }
  return [...results];
}

export function readWindowsRegistrySteamPath() {
  if (process.platform !== 'win32') return null;
  try {
    const output = execFileSync(
      'reg.exe',
      ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'],
      { encoding: 'utf8', timeout: 3000, windowsHide: true },
    );
    const match = output.match(/SteamPath\s+REG_\w+\s+(.+)/i);
    if (!match) return null;
    const raw = match[1].trim();
    return raw ? path.normalize(raw) : null;
  } catch {
    return null;
  }
}

function defaultSteamCandidates(platform, env) {
  const home = env.HOME || env.USERPROFILE || os.homedir();
  if (platform === 'win32') {
    const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const pf = env.ProgramFiles || 'C:\\Program Files';
    return [
      path.join(pf86, 'Steam'),
      path.join(pf, 'Steam'),
      'C:\\Steam',
      'D:\\Steam',
      'D:\\Game\\Steam',
      'D:\\Games\\Steam',
      'E:\\Steam',
      'E:\\Game\\Steam',
      'E:\\Games\\Steam',
      'F:\\Steam',
    ];
  }
  if (platform === 'darwin') {
    return [path.join(home, 'Library', 'Application Support', 'Steam')];
  }
  return [
    path.join(home, '.local', 'share', 'Steam'),
    path.join(home, '.steam', 'steam'),
    path.join(home, '.steam', 'root'),
    path.join(home, '.var', 'app', 'com.valvesoftware.Steam', '.local', 'share', 'Steam'),
  ];
}

/**
 * Discover all Steam root/library folders (deduplicated, existing directories).
 */
export function discoverSteamRoots(options = {}) {
  const {
    env = process.env,
    platform = process.platform,
    readRegistrySteamPath = readWindowsRegistrySteamPath,
    existsSync = fs.existsSync,
    readFileSync = fs.readFileSync,
  } = options;

  const seen = new Set();
  const queue = [];

  const pushUnique = (candidate) => {
    if (!candidate || typeof candidate !== 'string') return;
    const normalized = path.normalize(candidate.trim());
    if (!normalized) return;
    const key = platform === 'win32' ? normalized.toLowerCase() : normalized;
    if (seen.has(key)) return;
    seen.add(key);
    queue.push(normalized);
  };

  if (env.AGY_WE_STEAM_ROOT) {
    for (const part of env.AGY_WE_STEAM_ROOT.split(path.delimiter)) {
      pushUnique(part);
    }
  }

  const regPath = platform === 'win32' ? readRegistrySteamPath() : null;
  if (regPath) pushUnique(regPath);

  for (const candidate of defaultSteamCandidates(platform, env)) {
    pushUnique(candidate);
  }

  const existingRoots = [];
  for (let i = 0; i < queue.length; i += 1) {
    const root = queue[i];
    if (!existsSync(root)) continue;
    existingRoots.push(root);

    const vdfCandidates = [
      path.join(root, 'steamapps', 'libraryfolders.vdf'),
      path.join(root, 'config', 'libraryfolders.vdf'),
    ];
    for (const vdfPath of vdfCandidates) {
      if (!existsSync(vdfPath)) continue;
      try {
        const text = readFileSync(vdfPath, 'utf8');
        for (const lib of parseVdfLibraryPaths(text)) {
          pushUnique(lib);
        }
      } catch {
        // Ignore unreadable VDF files
      }
    }
  }

  return existingRoots;
}

/**
 * Find Wallpaper Engine installation directories, project directories, config.json,
 * and Steam Workshop 431960 directories across all discovered Steam libraries.
 */
export function discoverWallpaperEngineLocations(steamRoots, options = {}) {
  const { existsSync = fs.existsSync } = options;
  const installDirs = [];
  const workshopDirs = [];
  const defaultProjectDirs = [];
  const myProjectDirs = [];
  let configPath = null;

  const seenDirs = new Set();
  const addUnique = (arr, dir) => {
    const norm = path.normalize(dir);
    const key = process.platform === 'win32' ? norm.toLowerCase() : norm;
    if (seenDirs.has(key) || !existsSync(norm)) return;
    seenDirs.add(key);
    arr.push(norm);
  };

  for (const root of steamRoots) {
    const weDir = path.join(root, 'steamapps', 'common', 'wallpaper_engine');
    if (existsSync(weDir)) {
      addUnique(installDirs, weDir);
      const cfg = path.join(weDir, 'config.json');
      if (!configPath && existsSync(cfg)) {
        configPath = cfg;
      }
      addUnique(defaultProjectDirs, path.join(weDir, 'projects', 'defaultprojects'));
      addUnique(myProjectDirs, path.join(weDir, 'projects', 'myprojects'));
    }

    const wsDir = path.join(root, 'steamapps', 'workshop', 'content', '431960');
    if (existsSync(wsDir)) {
      addUnique(workshopDirs, wsDir);
    }
  }

  return {
    steamRoots,
    installDirs,
    workshopDirs,
    defaultProjectDirs,
    myProjectDirs,
    configPath,
  };
}

/**
 * Parse Wallpaper Engine config.json and return selected wallpapers per monitor.
 */
export function parseWeConfigSelectedWallpapers(configData) {
  if (!configData || typeof configData !== 'object') {
    return { userKey: null, monitors: [] };
  }

  const userKey = Object.keys(configData).find((key) => {
    const entry = configData[key];
    return entry && typeof entry === 'object' && entry.general?.wallpaperconfig?.selectedwallpapers;
  }) || null;

  if (!userKey) {
    return { userKey: null, monitors: [] };
  }

  const selected = configData[userKey].general.wallpaperconfig.selectedwallpapers;
  const monitors = [];

  for (const [monitor, info] of Object.entries(selected)) {
    if (!info || typeof info !== 'object') continue;
    const rawFile = typeof info.file === 'string' ? info.file.trim() : '';
    if (!rawFile) continue;
    const normalizedFile = path.normalize(rawFile);
    monitors.push({
      monitor,
      file: normalizedFile,
      dir: path.dirname(normalizedFile),
    });
  }

  monitors.sort((a, b) => a.monitor.localeCompare(b.monitor, undefined, { numeric: true }));
  return { userKey, monitors };
}

export function readWeSelectedWallpapers(configPath, options = {}) {
  const { existsSync = fs.existsSync, readFileSync = fs.readFileSync } = options;
  if (!configPath || !existsSync(configPath)) {
    return { userKey: null, monitors: [] };
  }
  try {
    const raw = readFileSync(configPath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    return parseWeConfigSelectedWallpapers(parsed);
  } catch {
    return { userKey: null, monitors: [] };
  }
}

export function getWindowsDesktopWallpaper(env = process.env, existsSync = fs.existsSync) {
  if (process.platform !== 'win32') return null;
  const appData = env.APPDATA;
  if (!appData) return null;
  const candidate = path.join(appData, 'Microsoft', 'Windows', 'Themes', 'TranscodedWallpaper');
  return existsSync(candidate) ? candidate : null;
}
