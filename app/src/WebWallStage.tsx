import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  checkFrameLuminance,
  extractDominantAccent,
  parseWeSchemeColor,
  uploadBlobToLoopback,
} from './baker';
import type {
  CapturedFrame,
  FfmpegInfo,
  WallpaperItem,
  WallpaperPropertyDef,
} from './types';

interface WebWallGLApi {
  mount(el: HTMLElement, options: Record<string, unknown>): Promise<WebWallInstance>;
  bytesSource(pkg: ArrayBuffer | Uint8Array, project?: unknown, key?: string): unknown;
  httpSource(baseUrl: string, init?: RequestInit): unknown;
}

interface WebWallInstance {
  readonly canvas: HTMLCanvasElement;
  readonly paused: boolean;
  pause(): void;
  resume(): void;
  setFps(fps: number): void;
  setFit(fit: 'cover' | 'contain' | 'stretch'): void;
  setProperties(props: Record<string, boolean | number | string>): void;
  pushPointer(u: number, v: number, buttons?: number): void;
  pointerLeave(): void;
  destroy(opts?: { releasePkgCache?: boolean }): void;
  on(event: 'ready' | 'error' | 'diagnostic', fn: (...args: unknown[]) => void): () => void;
}

let cachedWebWallPromise: Promise<WebWallGLApi> | null = null;

function loadWebWallGL(mediaOrigin: string, sessionToken: string): Promise<WebWallGLApi> {
  if (cachedWebWallPromise) return cachedWebWallPromise;
  const base = `${mediaOrigin}/${sessionToken}/engine`;
  cachedWebWallPromise = (async () => {
    try {
      const mod = await import(/* @vite-ignore */ `${base}/webwallgl.mjs`);
      if (mod && typeof mod.mount === 'function') return mod as WebWallGLApi;
    } catch {
      // Fallback to UMD script tag
    }
    return new Promise<WebWallGLApi>((resolve, reject) => {
      const existing = (globalThis as unknown as { WebWallGL?: WebWallGLApi }).WebWallGL;
      if (existing && typeof existing.mount === 'function') {
        resolve(existing);
        return;
      }
      const script = document.createElement('script');
      script.src = `${base}/webwallgl.global.min.js`;
      script.crossOrigin = 'anonymous';
      script.async = true;
      script.onload = () => {
        const api = (globalThis as unknown as { WebWallGL?: WebWallGLApi }).WebWallGL;
        if (api && typeof api.mount === 'function') resolve(api);
        else reject(new Error('WebWallGL 全局对象未初始化'));
      };
      script.onerror = () => reject(new Error('无法加载 WebWallGL 引擎脚本'));
      document.head.appendChild(script);
    });
  })().catch((err) => {
    cachedWebWallPromise = null;
    throw err;
  });
  return cachedWebWallPromise;
}

function rgbFloatToHex(str: unknown): string {
  if (typeof str !== 'string') return '#6366f1';
  const parts = str.trim().split(/\s+/).map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return '#6366f1';
  const toHex = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0');
  return `#${toHex(parts[0])}${toHex(parts[1])}${toHex(parts[2])}`;
}

function hexToRgbFloat(hex: string): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return '0.39 0.40 0.95';
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return `${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)}`;
}

type StageMode = 'loading' | 'live' | 'embedded-mp4' | 'video' | 'preview-fallback' | 'error';

interface Props {
  item: WallpaperItem;
  mediaOrigin: string;
  sessionToken: string;
  controlToken: string;
  ffmpeg: FfmpegInfo;
  properties: Record<string, WallpaperPropertyDef>;
  rawProject: unknown;
  propOverrides: Record<string, unknown>;
  onSaveProps: (token: string, values: Record<string, unknown>) => Promise<void>;
  onExtractFallback: (token: string) => Promise<{ found: boolean; url?: string; entryName?: string; reason?: string }>;
  onFrameCaptured: (frame: CapturedFrame, goToAppearance?: boolean) => void;
  onRecordedWebm: (uploadId: string, durationSec: number) => void;
  onCustomCoverUploaded: (token: string, previewUrl: string) => void;
  onUploadCustomCover: (token: string, uploadId: string) => Promise<{ previewUrl?: string }>;
  onNotify: (msg: string, type?: 'info' | 'success' | 'error') => void;
}

export const WebWallStage: React.FC<Props> = ({
  item,
  mediaOrigin,
  sessionToken,
  controlToken,
  ffmpeg,
  properties,
  rawProject,
  propOverrides,
  onSaveProps,
  onExtractFallback,
  onFrameCaptured,
  onRecordedWebm,
  onCustomCoverUploaded,
  onUploadCustomCover,
  onNotify,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const previewImgRef = useRef<HTMLImageElement | null>(null);
  const instanceRef = useRef<WebWallInstance | null>(null);
  const coverInputRef = useRef<HTMLInputElement | null>(null);

  const [mode, setMode] = useState<StageMode>(item.type === 'video' ? 'video' : 'loading');
  const [statusMsg, setStatusMsg] = useState<string>('正在初始化舞台…');
  const [fallbackUrl, setFallbackUrl] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [fpsCap, setFpsCap] = useState<number>(30);
  const [parallax, setParallax] = useState<boolean>(true);
  const [propValues, setPropValues] = useState<Record<string, unknown>>({});
  const [recording, setRecording] = useState(false);
  const [diagCount, setDiagCount] = useState(0);
  const [previewBust, setPreviewBust] = useState(0);

  const previewUrl = useMemo(
    () => `${mediaOrigin}/${sessionToken}/preview/${item.token}${previewBust ? `?t=${previewBust}` : ''}`,
    [mediaOrigin, sessionToken, item.token, previewBust],
  );
  const videoUrl = `${mediaOrigin}/${sessionToken}/media/${item.token}`;

  const sortedPropDefs = useMemo(
    () => Object.values(properties).sort((a, b) => (a.order ?? 9999) - (b.order ?? 9999)),
    [properties],
  );

  // Merge defaults + overrides
  useEffect(() => {
    const initial: Record<string, unknown> = {};
    for (const def of Object.values(properties)) {
      initial[def.key] = propOverrides[def.key] !== undefined ? propOverrides[def.key] : def.value;
    }
    setPropValues(initial);
  }, [item.token, properties, propOverrides]);

  const triggerSceneFallback = useCallback(
    async (reason: string) => {
      setStatusMsg(`实时渲染回退: ${reason}，尝试提取内嵌视频…`);
      try {
        const fb = await onExtractFallback(item.token);
        if (fb.found && fb.url) {
          setFallbackUrl(fb.url);
          setMode('embedded-mp4');
          setStatusMsg(`已降级至内嵌视频 (${fb.entryName || 'mp4'})：${reason}`);
          return;
        }
      } catch {
        // Proceed to preview fallback
      }
      if (item.hasPreview) {
        setMode('preview-fallback');
        setStatusMsg(`已降级至预览图：${reason}`);
      } else {
        setMode('error');
        setStatusMsg(`渲染失败且无可用回退：${reason}`);
      }
    },
    [item.token, item.hasPreview, onExtractFallback],
  );

  // Mount WebWallGL for scene items
  useEffect(() => {
    if (item.type !== 'scene') {
      setMode(item.type === 'video' ? 'video' : 'preview-fallback');
      setStatusMsg(item.type === 'video' ? '视频壁纸就绪（支持关键帧抓取）' : '静态图片壁纸');
      return;
    }

    let cancelled = false;
    let instance: WebWallInstance | null = null;
    setMode('loading');
    setFallbackUrl(null);
    setPaused(false);
    setDiagCount(0);
    setStatusMsg('正在加载 WebWallGL 与场景资源…');

    const run = async () => {
      const host = hostRef.current;
      if (!host) return;
      host.innerHTML = '';

      try {
        const api = await loadWebWallGL(mediaOrigin, sessionToken);
        if (cancelled) return;

        let source: unknown;
        if (item.sceneEntryType === 'pkg') {
          setStatusMsg('正在读取 scene.pkg…');
          const pkgUrl = `${mediaOrigin}/${sessionToken}/scene-files/${item.token}/scene.pkg`;
          const resp = await fetch(pkgUrl);
          if (!resp.ok) throw new Error(`读取 scene.pkg 失败 (${resp.status})`);
          const buf = await resp.arrayBuffer();
          if (cancelled) return;
          source = api.bytesSource(buf, rawProject || undefined, item.workshopId || item.token);
        } else {
          const baseUrl = `${mediaOrigin}/${sessionToken}/scene-files/${item.token}`;
          source = api.httpSource(baseUrl);
        }

        const initialProps: Record<string, boolean | number | string> = {};
        for (const [k, v] of Object.entries(propOverrides)) {
          if (typeof v === 'boolean' || typeof v === 'number' || typeof v === 'string') {
            initialProps[k] = v;
          }
        }

        setStatusMsg('正在装配 WebGL2 场景…');
        instance = await api.mount(host, {
          source,
          fit: 'cover',
          fps: fpsCap,
          volume: 0,
          autoplay: true,
          scriptTrust: 'off',
          properties: initialProps,
          mountTimeoutMs: 25000,
          onDiagnostic: (_msg: string, level: string) => {
            if (level === 'warn' || level === 'error') {
              setDiagCount((c) => c + 1);
            }
          },
          onError: (err: Error) => {
            if (!cancelled) triggerSceneFallback(err?.message || 'WebGL 错误');
          },
        });

        if (cancelled) {
          instance.destroy({ releasePkgCache: false });
          return;
        }

        instanceRef.current = instance;

        // Black-frame / blank-frame luminance gate with retries
        let passed = false;
        let lastReason = '';
        for (let attempt = 0; attempt < 6; attempt += 1) {
          await new Promise((r) => setTimeout(r, attempt === 0 ? 350 : 450));
          if (cancelled) return;
          const check = checkFrameLuminance(instance.canvas);
          if (check.ok) {
            passed = true;
            break;
          }
          lastReason = check.reason || '未通过亮度门禁';
        }

        if (!passed) {
          instance.destroy({ releasePkgCache: true });
          instanceRef.current = null;
          await triggerSceneFallback(lastReason || '首帧连续为黑屏');
          return;
        }

        setMode('live');
        setStatusMsg('WebWallGL 实时渲染中');
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        await triggerSceneFallback(msg);
      }
    };

    run();

    return () => {
      cancelled = true;
      if (instanceRef.current) {
        try {
          instanceRef.current.destroy({ releasePkgCache: false });
        } catch {}
        instanceRef.current = null;
      } else if (instance) {
        try {
          instance.destroy({ releasePkgCache: false });
        } catch {}
      }
    };
  }, [item.token, item.type, item.sceneEntryType, mediaOrigin, sessionToken]);

  // Apply FPS cap changes
  useEffect(() => {
    if (instanceRef.current && mode === 'live') {
      instanceRef.current.setFps(fpsCap);
    }
  }, [fpsCap, mode]);

  const togglePause = () => {
    const next = !paused;
    setPaused(next);
    if (instanceRef.current && mode === 'live') {
      if (next) instanceRef.current.pause();
      else instanceRef.current.resume();
    }
    if (videoRef.current && (mode === 'video' || mode === 'embedded-mp4')) {
      if (next) videoRef.current.pause();
      else videoRef.current.play().catch(() => {});
    }
  };

  const handlePropChange = (key: string, value: boolean | number | string) => {
    setPropValues((prev) => ({ ...prev, [key]: value }));
    if (instanceRef.current && mode === 'live') {
      instanceRef.current.setProperties({ [key]: value });
    }
    onSaveProps(item.token, { [key]: value }).catch(() => {});
  };

  const captureCurrentFrame = (goToAppearance = false) => {
    let sourceEl: HTMLCanvasElement | HTMLVideoElement | HTMLImageElement | null = null;
    let sourceKind: CapturedFrame['source'] = 'preview';

    if (mode === 'live' && instanceRef.current) {
      sourceEl = instanceRef.current.canvas;
      sourceKind = 'webwallgl';
    } else if ((mode === 'video' || mode === 'embedded-mp4') && videoRef.current && videoRef.current.videoWidth > 0) {
      sourceEl = videoRef.current;
      sourceKind = mode === 'embedded-mp4' ? 'embedded-mp4' : 'video';
    } else if (previewImgRef.current && previewImgRef.current.naturalWidth > 0) {
      sourceEl = previewImgRef.current;
      sourceKind = 'preview';
    }

    if (!sourceEl) {
      onNotify('当前没有可抓取的有效画面', 'error');
      return;
    }

    const lum = checkFrameLuminance(sourceEl);
    if (!lum.ok) {
      onNotify(`抓帧被亮度门禁拦截：${lum.reason}`, 'error');
      return;
    }

    const sw = sourceEl instanceof HTMLVideoElement
      ? sourceEl.videoWidth
      : sourceEl instanceof HTMLImageElement
        ? sourceEl.naturalWidth
        : sourceEl.width;
    const sh = sourceEl instanceof HTMLVideoElement
      ? sourceEl.videoHeight
      : sourceEl instanceof HTMLImageElement
        ? sourceEl.naturalHeight
        : sourceEl.height;

    const out = document.createElement('canvas');
    out.width = sw;
    out.height = sh;
    const ctx = out.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(sourceEl, 0, 0, sw, sh);
    const dataUrl = out.toDataURL('image/png');
    const accentHex = parseWeSchemeColor(item.schemeColor) || extractDominantAccent(sourceEl);
    onFrameCaptured({ source: sourceKind, dataUrl, width: sw, height: sh, accentHex }, goToAppearance);
    onNotify(`已抓取画面 (${sw}×${sh} · ${sourceKind})`, 'success');
  };

  const recordLoopClip = async () => {
    if (!ffmpeg.found) {
      onNotify('未检测到 ffmpeg，请先在「轮播与设置」中配置 ffmpeg 路径', 'error');
      return;
    }
    if (!instanceRef.current || mode !== 'live') {
      onNotify('当前仅支持在 WebWallGL 实时渲染模式下录制画布循环', 'error');
      return;
    }
    const canvas = instanceRef.current.canvas as HTMLCanvasElement & { captureStream?: (fps?: number) => MediaStream };
    if (typeof canvas.captureStream !== 'function' || typeof MediaRecorder === 'undefined') {
      onNotify('当前浏览器环境不支持 Canvas 录制 (MediaRecorder)', 'error');
      return;
    }

    const durationSec = 5;
    setRecording(true);
    setStatusMsg(`正在录制 ${durationSec}s 画面用于动态 WebP 压制…`);

    try {
      const stream = canvas.captureStream(15);
      const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
        ? 'video/webm;codecs=vp9'
        : 'video/webm';
      const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 4_000_000 });
      const chunks: BlobPart[] = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };
      const done = new Promise<Blob>((resolve, reject) => {
        recorder.onstop = () => resolve(new Blob(chunks, { type: 'video/webm' }));
        recorder.onerror = () => reject(new Error('录制失败'));
      });
      recorder.start();
      await new Promise((r) => setTimeout(r, durationSec * 1000));
      recorder.stop();
      const blob = await done;
      const uploaded = await uploadBlobToLoopback(mediaOrigin, sessionToken, controlToken, blob, 'media');
      onRecordedWebm(uploaded.uploadId, durationSec);
      setStatusMsg('录制完成，已送往外观面板压制动态 WebP');
      onNotify('录制完成，请在外观面板点击「压制并应用动态壁纸」', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '录制失败', 'error');
    } finally {
      setRecording(false);
    }
  };

  const handleCoverFile = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    try {
      const up = await uploadBlobToLoopback(mediaOrigin, sessionToken, controlToken, file, 'baked');
      const res = await onUploadCustomCover(item.token, up.uploadId);
      setPreviewBust(Date.now());
      onCustomCoverUploaded(item.token, res.previewUrl || previewUrl);
      onNotify('自定义封面已保存', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '上传封面失败', 'error');
    }
  };

  return (
    <div className="stage-layout">
      <div className="stage-viewport-wrap">
        <div
          className="stage-viewport"
          onPointerMove={(e) => {
            if (!parallax || !instanceRef.current || mode !== 'live') return;
            const rect = e.currentTarget.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return;
            const u = (e.clientX - rect.left) / rect.width;
            const v = (e.clientY - rect.top) / rect.height;
            instanceRef.current.pushPointer(u, v, e.buttons);
          }}
          onPointerLeave={() => {
            if (instanceRef.current && mode === 'live') {
              instanceRef.current.pointerLeave();
            }
          }}
        >
          <div ref={hostRef} className="stage-canvas-host" style={{ display: item.type === 'scene' ? 'block' : 'none' }} />

          {(mode === 'video' || mode === 'embedded-mp4') && (
            <video
              ref={videoRef}
              src={mode === 'embedded-mp4' && fallbackUrl ? fallbackUrl : videoUrl}
              crossOrigin="anonymous"
              autoPlay
              loop
              muted
              playsInline
              controls
            />
          )}

          {item.hasPreview && (
            <img
              ref={previewImgRef}
              className="stage-placeholder"
              src={previewUrl}
              crossOrigin="anonymous"
              alt={item.title}
              style={{
                opacity: mode === 'live' || mode === 'video' || mode === 'embedded-mp4' ? 0 : 1,
                pointerEvents: mode === 'live' || mode === 'video' || mode === 'embedded-mp4' ? 'none' : 'auto',
              }}
            />
          )}

          <div className="stage-status-bar">
            <span className="stage-pill">
              {statusMsg}
              {diagCount > 0 ? ` · 诊断 ${diagCount}` : ''}
            </span>
            <span className="stage-pill">{item.type.toUpperCase()}</span>
          </div>
        </div>

        <div className="stage-controls">
          <button className="btn" onClick={togglePause} disabled={mode === 'preview-fallback' || mode === 'error'}>
            {paused ? '继续播放' : '暂停'}
          </button>
          <select
            className="select"
            value={fpsCap}
            onChange={(e) => setFpsCap(Number(e.target.value))}
            disabled={item.type !== 'scene'}
          >
            <option value={15}>15 FPS</option>
            <option value={30}>30 FPS</option>
            <option value={60}>60 FPS</option>
          </select>
          <label className="chip" style={{ userSelect: 'none' }}>
            <input
              type="checkbox"
              checked={parallax}
              onChange={(e) => setParallax(e.target.checked)}
              disabled={item.type !== 'scene'}
            />
            鼠标视差
          </label>
          <button className="btn btn-primary" onClick={() => captureCurrentFrame(true)}>
            抓取当前帧去烘焙
          </button>
          {item.type === 'scene' && (
            <button className="btn" onClick={recordLoopClip} disabled={recording || mode !== 'live'}>
              {recording ? '录制中 (5s)…' : '录制 5s 动态 WebP'}
            </button>
          )}
          <input ref={coverInputRef} type="file" accept="image/*" hidden onChange={handleCoverFile} />
          <button className="btn" onClick={() => coverInputRef.current?.click()}>
            上传自定义截屏
          </button>
        </div>

        {mode === 'error' && (
          <div className="error-banner">
            此壁纸无法自动渲染：{statusMsg}。你可以通过「上传自定义截屏」手动指定静态封面。
          </div>
        )}
        {mode === 'preview-fallback' && item.type === 'scene' && (
          <div className="warn-banner">
            已按五级降级链回退至作者预览图：{statusMsg}。
          </div>
        )}
      </div>

      <div className="stage-sidebar">
        <div className="panel">
          <h3 className="panel-title">壁纸信息</h3>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>{item.title}</div>
          <div className="muted">
            类型：{item.type}
            {item.sceneEntryType ? ` (${item.sceneEntryType})` : ''}
            {item.workshopId ? ` · 工坊 ${item.workshopId}` : ''}
          </div>
          {item.tags.length > 0 && (
            <div className="filter-row" style={{ marginTop: 8, marginBottom: 0 }}>
              {item.tags.slice(0, 6).map((t) => (
                <span key={t} className="badge">{t}</span>
              ))}
            </div>
          )}
        </div>

        <div className="panel">
          <h3 className="panel-title">
            <span>自定义属性</span>
            <span className="muted">{sortedPropDefs.length} 项</span>
          </h3>
          {sortedPropDefs.length === 0 ? (
            <div className="muted">此壁纸未声明可调节的 project.json 属性。</div>
          ) : (
            sortedPropDefs.map((def) => {
              const val = propValues[def.key] ?? def.value;
              if (def.type === 'bool') {
                return (
                  <label key={def.key} className="row-between" style={{ marginBottom: 8, cursor: 'pointer' }}>
                    <span style={{ fontSize: 12 }}>{def.text}</span>
                    <input
                      type="checkbox"
                      checked={Boolean(val)}
                      onChange={(e) => handlePropChange(def.key, e.target.checked)}
                    />
                  </label>
                );
              }
              if (def.type === 'slider') {
                const min = def.min ?? 0;
                const max = def.max ?? 100;
                const step = def.step ?? (max - min <= 2 ? 0.01 : 1);
                const numVal = Number(val ?? min);
                return (
                  <div key={def.key} className="prop-row">
                    <div className="prop-label">
                      <span>{def.text}</span>
                      <span>{Number.isFinite(numVal) ? numVal.toFixed(step < 1 ? 2 : 0) : ''}</span>
                    </div>
                    <input
                      type="range"
                      min={min}
                      max={max}
                      step={step}
                      value={Number.isFinite(numVal) ? numVal : min}
                      onChange={(e) => handlePropChange(def.key, Number(e.target.value))}
                    />
                  </div>
                );
              }
              if (def.type === 'combo' && Array.isArray(def.options)) {
                return (
                  <div key={def.key} className="prop-row">
                    <div className="prop-label"><span>{def.text}</span></div>
                    <select
                      className="select"
                      value={String(val ?? '')}
                      onChange={(e) => handlePropChange(def.key, e.target.value)}
                    >
                      {def.options.map((opt) => (
                        <option key={String(opt.value)} value={String(opt.value)}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              }
              if (def.type === 'color') {
                return (
                  <div key={def.key} className="row-between" style={{ marginBottom: 8 }}>
                    <span style={{ fontSize: 12 }}>{def.text}</span>
                    <input
                      type="color"
                      value={rgbFloatToHex(val)}
                      onChange={(e) => handlePropChange(def.key, hexToRgbFloat(e.target.value))}
                    />
                  </div>
                );
              }
              return (
                <div key={def.key} className="prop-row">
                  <div className="prop-label"><span>{def.text}</span></div>
                  <input
                    className="input"
                    value={String(val ?? '')}
                    onChange={(e) => handlePropChange(def.key, e.target.value)}
                  />
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
