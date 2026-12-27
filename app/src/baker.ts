export interface LuminanceCheckResult {
  ok: boolean;
  avg: number;
  std: number;
  reason?: string;
}

const MAX_BAKED_BYTES = Math.floor(3.8 * 1024 * 1024);

/**
 * Downsample a canvas/image/video to 64x36 and verify luminance mean & std
 * to reject black or flat/blank unrendered frames.
 */
export function checkFrameLuminance(
  source: HTMLCanvasElement | HTMLImageElement | HTMLVideoElement,
): LuminanceCheckResult {
  const w = 64;
  const h = 36;
  const probe = document.createElement('canvas');
  probe.width = w;
  probe.height = h;
  const ctx = probe.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { ok: true, avg: 0.5, std: 0.1 };

  try {
    ctx.drawImage(source, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    const count = w * h;
    let sum = 0;
    let sumSq = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i] / 255;
      const g = data[i + 1] / 255;
      const b = data[i + 2] / 255;
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      sum += lum;
      sumSq += lum * lum;
    }
    const avg = sum / count;
    const variance = Math.max(0, sumSq / count - avg * avg);
    const std = Math.sqrt(variance);
    if (avg < 0.02) {
      return { ok: false, avg, std, reason: `近全黑画面 (L_avg=${avg.toFixed(3)})` };
    }
    if (std < 0.008) {
      return { ok: false, avg, std, reason: `纯色/未渲染完成 (L_std=${std.toFixed(4)})` };
    }
    return { ok: true, avg, std };
  } catch (err) {
    return { ok: false, avg: 0, std: 0, reason: err instanceof Error ? err.message : '无法读取像素（可能跨域污染）' };
  }
}

/**
 * Sample dominant accent color from an image/canvas/video using a quantized hue histogram
 * that favors saturated mid-tone pixels over near-black/near-white greys.
 */
export function extractDominantAccent(
  source: HTMLCanvasElement | HTMLImageElement | HTMLVideoElement,
  fallbackHex = '#6366f1',
): string {
  const w = 48;
  const h = 27;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return fallbackHex;

  try {
    ctx.drawImage(source, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    const buckets = new Map<number, { weight: number; r: number; g: number; b: number }>();

    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const a = data[i + 3];
      if (a < 180) continue;

      const rn = r / 255;
      const gn = g / 255;
      const bn = b / 255;
      const max = Math.max(rn, gn, bn);
      const min = Math.min(rn, gn, bn);
      const delta = max - min;
      const l = (max + min) / 2;
      if (l < 0.14 || l > 0.88) continue;
      const s = delta === 0 ? 0 : delta / (1 - Math.abs(2 * l - 1));
      if (s < 0.18) continue;

      let hDeg = 0;
      if (delta !== 0) {
        if (max === rn) hDeg = ((gn - bn) / delta + (gn < bn ? 6 : 0)) * 60;
        else if (max === gn) hDeg = ((bn - rn) / delta + 2) * 60;
        else hDeg = ((rn - gn) / delta + 4) * 60;
      }
      const bin = Math.floor(hDeg / 18); // 20 hue bins
      const weight = s * (1 - Math.abs(l - 0.52) * 1.4);
      const prev = buckets.get(bin) || { weight: 0, r: 0, g: 0, b: 0 };
      prev.weight += weight;
      prev.r += r * weight;
      prev.g += g * weight;
      prev.b += b * weight;
      buckets.set(bin, prev);
    }

    let best: { weight: number; r: number; g: number; b: number } | null = null;
    for (const entry of buckets.values()) {
      if (!best || entry.weight > best.weight) best = entry;
    }
    if (!best || best.weight <= 0) return fallbackHex;
    const toHex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
    return `#${toHex(best.r / best.weight)}${toHex(best.g / best.weight)}${toHex(best.b / best.weight)}`;
  } catch {
    return fallbackHex;
  }
}

export function parseWeSchemeColor(str?: string | null): string | null {
  if (!str) return null;
  const parts = str.trim().split(/\s+/).map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  const toHex = (v: number) => Math.max(0, Math.min(255, Math.round(Math.max(0, Math.min(1, v)) * 255)))
    .toString(16)
    .padStart(2, '0');
  return `#${toHex(parts[0])}${toHex(parts[1])}${toHex(parts[2])}`;
}

export function loadImageCrossOrigin(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`图片加载失败: ${url}`));
    img.src = url;
  });
}

function sourceDimensions(src: HTMLCanvasElement | HTMLImageElement | HTMLVideoElement): { w: number; h: number } {
  if (src instanceof HTMLVideoElement) return { w: src.videoWidth, h: src.videoHeight };
  if (src instanceof HTMLImageElement) return { w: src.naturalWidth || src.width, h: src.naturalHeight || src.height };
  return { w: src.width, h: src.height };
}

export interface BakeOptions {
  targetWidth: number;
  targetHeight: number;
  blurPx: number;
  scrimAlpha: number;
  scrimColor?: string;
  focalX: number;
  focalY: number;
  maxBytes?: number;
}

function canvasToBlob(canvas: HTMLCanvasElement, mime: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), mime, quality));
}

/**
 * Bake source image/canvas/video to WebP with cover crop, edge-padded blur, and scrim overlay.
 * Automatically steps down quality to stay <= maxBytes (default 3.8 MiB).
 */
export async function bakeToWebpBlob(
  source: HTMLCanvasElement | HTMLImageElement | HTMLVideoElement,
  opts: BakeOptions,
): Promise<{ blob: Blob; quality: number; width: number; height: number; mime: string }> {
  const {
    targetWidth,
    targetHeight,
    blurPx,
    scrimAlpha,
    scrimColor = '#0b1020',
    focalX,
    focalY,
    maxBytes = MAX_BAKED_BYTES,
  } = opts;

  const { w: sw, h: sh } = sourceDimensions(source);
  if (!sw || !sh) throw new Error('源画面尺寸无效');

  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建 2D Canvas 上下文');

  const srcRatio = sw / sh;
  const dstRatio = targetWidth / targetHeight;
  let drawW = targetWidth;
  let drawH = targetHeight;
  if (srcRatio > dstRatio) {
    drawH = targetHeight;
    drawW = targetHeight * srcRatio;
  } else {
    drawW = targetWidth;
    drawH = targetWidth / srcRatio;
  }
  const fx = Math.max(0, Math.min(1, focalX));
  const fy = Math.max(0, Math.min(1, focalY));
  const pad = blurPx > 0 ? Math.ceil(blurPx * 2) : 0;
  const dx = (targetWidth - drawW) * fx - pad;
  const dy = (targetHeight - drawH) * fy - pad;

  ctx.save();
  ctx.fillStyle = scrimColor;
  ctx.fillRect(0, 0, targetWidth, targetHeight);
  if (blurPx > 0) {
    ctx.filter = `blur(${blurPx}px)`;
  }
  ctx.drawImage(source, dx, dy, drawW + pad * 2, drawH + pad * 2);
  ctx.restore();

  if (scrimAlpha > 0) {
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(0.92, scrimAlpha));
    ctx.fillStyle = scrimColor;
    ctx.fillRect(0, 0, targetWidth, targetHeight);
    ctx.restore();
  }

  const qualities = [0.90, 0.82, 0.74, 0.65, 0.55];
  for (const q of qualities) {
    const blob = await canvasToBlob(canvas, 'image/webp', q);
    if (blob && blob.type === 'image/webp' && blob.size <= maxBytes) {
      return { blob, quality: q, width: targetWidth, height: targetHeight, mime: 'image/webp' };
    }
  }
  const jpegFallback = await canvasToBlob(canvas, 'image/jpeg', 0.82);
  if (jpegFallback && jpegFallback.size <= maxBytes) {
    return { blob: jpegFallback, quality: 0.82, width: targetWidth, height: targetHeight, mime: 'image/jpeg' };
  }
  throw new Error('烘焙后的壁纸超过 3.8 MiB 上限，请适当降低分辨率或增加模糊度');
}

export async function uploadBlobToLoopback(
  mediaOrigin: string,
  sessionToken: string,
  controlToken: string,
  blob: Blob,
  kind: 'baked' | 'media' = 'baked',
): Promise<{ uploadId: string; size: number; contentType: string }> {
  const url = `${mediaOrigin}/${sessionToken}/upload?kind=${kind}`;
  const headers: Record<string, string> = { 'Content-Type': blob.type || 'application/octet-stream' };
  if (controlToken) headers['X-AGY-WE-Control'] = controlToken;
  const resp = await fetch(url, {
    method: 'POST',
    headers,
    body: blob,
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`本地媒体上传失败 (${resp.status}): ${errText}`);
  }
  return resp.json();
}
