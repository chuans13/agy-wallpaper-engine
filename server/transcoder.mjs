import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';

const DEFAULT_MAX_ANIM_BYTES = Math.floor(3.8 * 1024 * 1024);

function verifyFfmpegBinary(binPath) {
  if (!binPath || typeof binPath !== 'string') return null;
  try {
    const out = execFileSync(binPath, ['-version'], {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
    });
    const firstLine = (out.split(/\r?\n/)[0] || '').trim();
    if (/ffmpeg version/i.test(firstLine)) {
      return { found: true, path: binPath, version: firstLine };
    }
    return null;
  } catch {
    return null;
  }
}

function commonFfmpegPaths() {
  const home = os.homedir();
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    return [
      'C:\\ffmpeg\\bin\\ffmpeg.exe',
      'C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe',
      path.join(localAppData, 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe'),
      path.join(home, 'scoop', 'shims', 'ffmpeg.exe'),
      path.join(home, 'ffmpeg', 'bin', 'ffmpeg.exe'),
    ];
  }
  if (process.platform === 'darwin') {
    return [
      '/opt/homebrew/bin/ffmpeg',
      '/usr/local/bin/ffmpeg',
    ];
  }
  return [
    '/usr/bin/ffmpeg',
    '/usr/local/bin/ffmpeg',
  ];
}

export function detectFfmpeg(configuredPath = '') {
  const tried = [];

  if (configuredPath && configuredPath.trim()) {
    const trimmed = configuredPath.trim();
    tried.push(trimmed);
    const verified = verifyFfmpegBinary(trimmed);
    if (verified) return verified;
  }

  // Try PATH
  try {
    const locator = process.platform === 'win32' ? 'where.exe' : 'which';
    const found = execFileSync(locator, ['ffmpeg'], {
      encoding: 'utf8',
      timeout: 2500,
      windowsHide: true,
    });
    const first = found.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    if (first) {
      tried.push(first);
      const verified = verifyFfmpegBinary(first);
      if (verified) return verified;
    }
  } catch {
    // Not in PATH
  }

  for (const candidate of commonFfmpegPaths()) {
    if (!fs.existsSync(candidate)) continue;
    tried.push(candidate);
    const verified = verifyFfmpegBinary(candidate);
    if (verified) return verified;
  }

  return {
    found: false,
    path: null,
    version: null,
    tried,
  };
}

function runFfmpeg(ffmpegPath, args, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    execFile(
      ffmpegPath,
      args,
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (err, _stdout, stderr) => {
        if (err) {
          reject(new Error(`ffmpeg failed: ${String(stderr || err.message).slice(-500)}`));
        } else {
          resolve();
        }
      },
    );
  });
}

function buildFilterGraph({ width, fps, blurPx = 0, scrimAlpha = 0, scrimColor = 'black' }) {
  const filters = [
    `fps=${Math.max(4, Math.min(30, Math.round(fps)))}`,
    `scale=${Math.max(320, Math.round(width))}:-2:flags=lanczos`,
  ];
  if (blurPx > 0) {
    const sigma = Math.max(0.5, Math.min(20, blurPx * 0.5));
    filters.push(`gblur=sigma=${sigma.toFixed(1)}`);
  }
  if (scrimAlpha > 0) {
    const safeAlpha = Math.max(0, Math.min(0.9, scrimAlpha)).toFixed(2);
    const safeColor = /^[#0-9a-zA-Z]+$/.test(scrimColor) ? scrimColor : 'black';
    filters.push(`drawbox=x=0:y=0:w=iw:h=ih:color=${safeColor}@${safeAlpha}:t=fill`);
  }
  return filters.join(',');
}

/**
 * Transcode video/WebM into an animated WebP strictly <= maxBytes (default 3.8 MiB)
 * using a quality -> fps -> width ladder.
 */
export async function transcodeToAnimatedWebp(options) {
  const {
    ffmpegPath,
    inputPath,
    outputPath,
    startSec = 0,
    durationSec = 5,
    width = 1280,
    fps = 15,
    blurPx = 0,
    scrimAlpha = 0,
    scrimColor = '0x0b1020',
    maxBytes = DEFAULT_MAX_ANIM_BYTES,
  } = options;

  if (!ffmpegPath) throw new Error('ffmpegPath is required');
  if (!fs.existsSync(inputPath)) throw new Error(`Input media not found: ${inputPath}`);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });

  const safeStart = Math.max(0, Number(startSec) || 0);
  const safeDuration = Math.max(1, Math.min(10, Number(durationSec) || 5));

  const baseWidth = Math.max(640, Math.min(1920, Math.round(width)));
  const baseFps = Math.max(8, Math.min(24, Math.round(fps)));

  const attempts = [
    { width: baseWidth, fps: baseFps, quality: 75 },
    { width: baseWidth, fps: baseFps, quality: 60 },
    { width: baseWidth, fps: baseFps, quality: 45 },
    { width: baseWidth, fps: Math.min(baseFps, 12), quality: 48 },
    { width: Math.min(baseWidth, 960), fps: Math.min(baseFps, 10), quality: 45 },
    { width: Math.min(baseWidth, 800), fps: 8, quality: 38 },
  ];

  let lastSize = 0;
  let chosen = null;

  for (const step of attempts) {
    const vf = buildFilterGraph({
      width: step.width,
      fps: step.fps,
      blurPx,
      scrimAlpha,
      scrimColor,
    });
    const args = [
      '-y',
      '-ss', String(safeStart),
      '-t', String(safeDuration),
      '-i', inputPath,
      '-vf', vf,
      '-vcodec', 'libwebp',
      '-lossless', '0',
      '-compression_level', '4',
      '-q:v', String(step.quality),
      '-loop', '0',
      '-an',
      '-vsync', '0',
      outputPath,
    ];
    await runFfmpeg(ffmpegPath, args);
    const stat = fs.statSync(outputPath);
    lastSize = stat.size;
    if (stat.size <= maxBytes) {
      chosen = { ...step, size: stat.size };
      break;
    }
  }

  if (!chosen) {
    throw new Error(`Could not compress animated WebP below ${(maxBytes / 1024 / 1024).toFixed(2)} MiB (smallest: ${(lastSize / 1024 / 1024).toFixed(2)} MiB)`);
  }

  return chosen;
}
