import fs from 'node:fs';
import path from 'node:path';

const MAX_HEADER_BYTES = 16 * 1024 * 1024;
const MAX_ENTRY_COUNT = 50000;
const VIDEO_EXTS = new Set(['.mp4', '.webm']);

/**
 * Parse a Wallpaper Engine PKGV container header from a Buffer.
 * Format:
 *   int32LE verLen, ascii ver ("PKGVxxxx"),
 *   int32LE entryCount,
 *   repeat entryCount: int32LE nameLen, utf8 name, int32LE offset, int32LE length
 *   dataStart = cursor after entry table
 */
export function parsePkgHeaderFromBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) {
    throw new Error('Buffer too small to be a PKGV container');
  }
  const verLen = buf.readInt32LE(0);
  if (verLen < 4 || verLen > 64 || 4 + verLen + 4 > buf.length) {
    throw new Error(`Invalid PKGV version string length: ${verLen}`);
  }
  const version = buf.subarray(4, 4 + verLen).toString('ascii');
  if (!version.startsWith('PKGV')) {
    throw new Error(`Unsupported container magic: ${version}`);
  }

  let cursor = 4 + verLen;
  const entryCount = buf.readInt32LE(cursor);
  cursor += 4;
  if (entryCount < 0 || entryCount > MAX_ENTRY_COUNT) {
    throw new Error(`Invalid PKGV entry count: ${entryCount}`);
  }

  const entries = [];
  for (let i = 0; i < entryCount; i += 1) {
    if (cursor + 4 > buf.length) {
      throw new Error(`Truncated PKGV entry table at index ${i}`);
    }
    const nameLen = buf.readInt32LE(cursor);
    cursor += 4;
    if (nameLen <= 0 || nameLen > 1024 || cursor + nameLen + 8 > buf.length) {
      throw new Error(`Invalid PKGV entry name length at index ${i}: ${nameLen}`);
    }
    const name = buf.subarray(cursor, cursor + nameLen).toString('utf8');
    cursor += nameLen;
    const offset = buf.readUInt32LE(cursor);
    const length = buf.readUInt32LE(cursor + 4);
    cursor += 8;
    entries.push({ name, offset, length });
  }

  return {
    version,
    entryCount,
    entries,
    dataStart: cursor,
  };
}

export function listPkgEntries(pkgPath) {
  const stat = fs.statSync(pkgPath);
  const fd = fs.openSync(pkgPath, 'r');
  try {
    const readSize = Math.min(stat.size, MAX_HEADER_BYTES);
    const buf = Buffer.allocUnsafe(readSize);
    const bytesRead = fs.readSync(fd, buf, 0, readSize, 0);
    const header = parsePkgHeaderFromBuffer(buf.subarray(0, bytesRead));
    return { ...header, fileSize: stat.size };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Extract the largest embedded MP4/WebM entry from a scene.pkg into cacheDir/extracted/<token>.<ext>.
 * Uses source mtime+size metadata for caching.
 */
export function extractEmbeddedMp4(pkgPath, cacheDir, token) {
  if (!pkgPath || !fs.existsSync(pkgPath)) {
    return { found: false, reason: 'scene.pkg not found' };
  }

  let header;
  try {
    header = listPkgEntries(pkgPath);
  } catch (err) {
    return { found: false, reason: `Failed to parse scene.pkg: ${err.message}` };
  }

  const candidates = header.entries
    .filter((e) => VIDEO_EXTS.has(path.extname(e.name).toLowerCase()) && e.length > 0)
    .sort((a, b) => b.length - a.length);

  if (candidates.length === 0) {
    return { found: false, reason: 'No embedded MP4/WebM video found in scene.pkg' };
  }

  const best = candidates[0];
  const absStart = header.dataStart + best.offset;
  if (absStart < header.dataStart || absStart + best.length > header.fileSize) {
    return { found: false, reason: `Embedded video bounds out of range: ${best.name}` };
  }

  const ext = path.extname(best.name).toLowerCase();
  const outDir = path.join(cacheDir, 'extracted');
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, `${token}${ext}`);
  const metaFile = path.join(outDir, `${token}.json`);

  const stat = fs.statSync(pkgPath);
  const cacheSig = `${stat.size}:${Math.floor(stat.mtimeMs)}:${best.name}:${best.length}`;
  if (fs.existsSync(outFile) && fs.existsSync(metaFile)) {
    try {
      const cached = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
      if (cached.sig === cacheSig) {
        return {
          found: true,
          filePath: outFile,
          entryName: best.name,
          size: best.length,
          ext,
          cached: true,
        };
      }
    } catch {
      // Re-extract if metadata unreadable
    }
  }

  const fd = fs.openSync(pkgPath, 'r');
  const tmpFile = `${outFile}.tmp`;
  try {
    const outFd = fs.openSync(tmpFile, 'w');
    try {
      const chunkSize = 1024 * 1024;
      const chunk = Buffer.allocUnsafe(Math.min(chunkSize, best.length));
      let remaining = best.length;
      let pos = absStart;
      while (remaining > 0) {
        const toRead = Math.min(chunk.length, remaining);
        const n = fs.readSync(fd, chunk, 0, toRead, pos);
        if (n <= 0) throw new Error('Unexpected EOF while extracting embedded video');
        fs.writeSync(outFd, chunk, 0, n);
        pos += n;
        remaining -= n;
      }
    } finally {
      fs.closeSync(outFd);
    }
    fs.renameSync(tmpFile, outFile);
    fs.writeFileSync(metaFile, JSON.stringify({ sig: cacheSig, entryName: best.name, size: best.length, ext }));
    return {
      found: true,
      filePath: outFile,
      entryName: best.name,
      size: best.length,
      ext,
      cached: false,
    };
  } catch (err) {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {}
    return { found: false, reason: `Extraction error: ${err.message}` };
  } finally {
    fs.closeSync(fd);
  }
}

const AUX_TEX_RE = /mask|normal|particle|noise|lut|effect|bloom|glow|shadow|alpha|depth/i;
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);
const JPEG_EOI = Buffer.from([0xff, 0xd9]);
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_IEND = Buffer.from([0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
const MIN_EMBEDDED_IMAGE_BYTES = 4096;

function detectEmbeddedImageFormat(headerBuf) {
  const jpgIdx = headerBuf.indexOf(JPEG_MAGIC);
  if (jpgIdx >= 0) return { ext: '.jpg', startOffset: jpgIdx, kind: 'jpeg' };
  const pngIdx = headerBuf.indexOf(PNG_MAGIC);
  if (pngIdx >= 0) return { ext: '.png', startOffset: pngIdx, kind: 'png' };
  const riffIdx = headerBuf.indexOf(Buffer.from('RIFF', 'ascii'));
  if (riffIdx >= 0 && riffIdx + 12 <= headerBuf.length && headerBuf.subarray(riffIdx + 8, riffIdx + 12).toString('ascii') === 'WEBP') {
    return { ext: '.webp', startOffset: riffIdx, kind: 'webp' };
  }
  return null;
}

function sliceEmbeddedImageBuffer(entryBuf, fmt) {
  const start = fmt.startOffset;
  if (fmt.kind === 'jpeg') {
    const eoi = entryBuf.lastIndexOf(JPEG_EOI);
    const end = eoi > start ? eoi + 2 : entryBuf.length;
    const out = entryBuf.subarray(start, end);
    return out.length > MIN_EMBEDDED_IMAGE_BYTES ? out : null;
  }
  if (fmt.kind === 'png') {
    const iend = entryBuf.indexOf(PNG_IEND, start);
    const end = iend > start ? iend + 8 : entryBuf.length;
    const out = entryBuf.subarray(start, end);
    return out.length > MIN_EMBEDDED_IMAGE_BYTES ? out : null;
  }
  if (fmt.kind === 'webp') {
    if (start + 8 > entryBuf.length) return null;
    const riffLen = entryBuf.readUInt32LE(start + 4);
    const end = Math.min(entryBuf.length, start + 8 + riffLen);
    const out = entryBuf.subarray(start, end);
    return out.length > MIN_EMBEDDED_IMAGE_BYTES ? out : null;
  }
  return null;
}

/**
 * Extract the largest embedded JPEG/PNG/WebP image inside a scene.pkg's main .tex entry
 * into cacheDir/extracted/<token>-tex.<ext>. Used as a crisp 4K static fallback when
 * WebGL2 is unavailable or a scene crashes the GPU context.
 */
export function extractEmbeddedTexImage(pkgPath, cacheDir, token) {
  if (!pkgPath || !fs.existsSync(pkgPath)) {
    return { found: false, reason: 'scene.pkg not found' };
  }

  let header;
  try {
    header = listPkgEntries(pkgPath);
  } catch (err) {
    return { found: false, reason: `Failed to parse scene.pkg: ${err.message}` };
  }

  const allTex = header.entries
    .filter((e) => path.extname(e.name).toLowerCase() === '.tex' && e.length > MIN_EMBEDDED_IMAGE_BYTES)
    .sort((a, b) => b.length - a.length);

  if (allTex.length === 0) {
    return { found: false, reason: 'No .tex texture entries found in scene.pkg' };
  }

  const primaryTex = allTex.filter((e) => !AUX_TEX_RE.test(e.name));
  const candidates = (primaryTex.length > 0 ? primaryTex : allTex).slice(0, 6);

  const fd = fs.openSync(pkgPath, 'r');
  try {
    let chosen = null;
    let chosenFmt = null;
    const probeBuf = Buffer.allocUnsafe(512);

    for (const entry of candidates) {
      const absStart = header.dataStart + entry.offset;
      if (absStart < header.dataStart || absStart + entry.length > header.fileSize) continue;
      const toRead = Math.min(512, entry.length);
      const n = fs.readSync(fd, probeBuf, 0, toRead, absStart);
      if (n <= 0) continue;
      const fmt = detectEmbeddedImageFormat(probeBuf.subarray(0, n));
      if (fmt) {
        chosen = entry;
        chosenFmt = fmt;
        break;
      }
    }

    if (!chosen || !chosenFmt) {
      return { found: false, reason: 'No embedded JPEG/PNG/WebP found in main .tex entries' };
    }

    const outDir = path.join(cacheDir, 'extracted');
    fs.mkdirSync(outDir, { recursive: true });
    const outFile = path.join(outDir, `${token}-tex${chosenFmt.ext}`);
    const metaFile = path.join(outDir, `${token}-tex.json`);
    const stat = fs.statSync(pkgPath);
    const cacheSig = `${stat.size}:${Math.floor(stat.mtimeMs)}:${chosen.name}:${chosen.length}`;

    if (fs.existsSync(outFile) && fs.existsSync(metaFile)) {
      try {
        const cached = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
        if (cached.sig === cacheSig) {
          return {
            found: true,
            filePath: outFile,
            entryName: chosen.name,
            size: cached.size,
            ext: chosenFmt.ext,
            cached: true,
          };
        }
      } catch {}
    }

    const absStart = header.dataStart + chosen.offset;
    const entryBuf = Buffer.allocUnsafe(chosen.length);
    let readTotal = 0;
    while (readTotal < chosen.length) {
      const n = fs.readSync(fd, entryBuf, readTotal, chosen.length - readTotal, absStart + readTotal);
      if (n <= 0) throw new Error('Unexpected EOF while extracting embedded .tex image');
      readTotal += n;
    }

    const imgBuf = sliceEmbeddedImageBuffer(entryBuf, chosenFmt);
    if (!imgBuf) {
      return { found: false, reason: `Embedded image too small or invalid in ${chosen.name}` };
    }

    const tmpFile = `${outFile}.tmp`;
    try {
      fs.writeFileSync(tmpFile, imgBuf);
      fs.renameSync(tmpFile, outFile);
      fs.writeFileSync(metaFile, JSON.stringify({ sig: cacheSig, entryName: chosen.name, size: imgBuf.length, ext: chosenFmt.ext }));
    } catch (err) {
      try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch {}
      throw err;
    }

    return {
      found: true,
      filePath: outFile,
      entryName: chosen.name,
      size: imgBuf.length,
      ext: chosenFmt.ext,
      cached: false,
    };
  } catch (err) {
    return { found: false, reason: `TEX extraction error: ${err.message}` };
  } finally {
    fs.closeSync(fd);
  }
}
