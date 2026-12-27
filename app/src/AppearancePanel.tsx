import React, { useEffect, useState } from 'react';
import {
  bakeToWebpBlob,
  extractDominantAccent,
  loadImageCrossOrigin,
  parseWeSchemeColor,
  uploadBlobToLoopback,
} from './baker';
import type {
  ActiveWallpaperInfo,
  AppearanceSettings,
  CapturedFrame,
  FfmpegInfo,
  WallpaperItem,
} from './types';

interface Props {
  selectedItem: WallpaperItem | null;
  capturedFrame: CapturedFrame | null;
  recordedUploadId: string | null;
  desktopFallbackActive: boolean;
  mediaOrigin: string;
  sessionToken: string;
  controlToken: string;
  appearance: AppearanceSettings;
  ffmpeg: FfmpegInfo;
  activeWallpaper: ActiveWallpaperInfo | null;
  onSaveAppearance: (patch: Partial<AppearanceSettings>) => Promise<void>;
  onApplyStatic: (payload: Record<string, unknown>) => Promise<{ ok?: boolean; homeBytes?: number; chatBytes?: number; contrastReport?: Record<string, Record<string, number>> }>;
  onApplyAnimated: (payload: Record<string, unknown>) => Promise<{ ok?: boolean; homeBytes?: number; chatBytes?: number; contrastReport?: Record<string, Record<string, number>> }>;
  onNotify: (msg: string, type?: 'info' | 'success' | 'error') => void;
}

export const AppearancePanel: React.FC<Props> = ({
  selectedItem,
  capturedFrame,
  recordedUploadId,
  desktopFallbackActive,
  mediaOrigin,
  sessionToken,
  controlToken,
  appearance,
  ffmpeg,
  activeWallpaper,
  onSaveAppearance,
  onApplyStatic,
  onApplyAnimated,
  onNotify,
}) => {
  const [local, setLocal] = useState<AppearanceSettings>(appearance);
  const [busy, setBusy] = useState(false);
  const [lastResult, setLastResult] = useState<{
    homeBytes?: number | null;
    chatBytes?: number | null;
    contrastReport?: Record<string, Record<string, number>>;
  } | null>(null);

  useEffect(() => {
    setLocal(appearance);
  }, [appearance]);

  const update = (patch: Partial<AppearanceSettings>) => {
    const next = { ...local, ...patch };
    setLocal(next);
    onSaveAppearance(patch).catch(() => {});
  };

  const previewImageUrl = capturedFrame?.dataUrl
    || (desktopFallbackActive ? `${mediaOrigin}/${sessionToken}/desktop-fallback` : null)
    || (selectedItem?.hasPreview ? `${mediaOrigin}/${sessionToken}/preview/${selectedItem.token}` : null);

  const canAnimate = ffmpeg.found && (Boolean(recordedUploadId) || selectedItem?.type === 'video');

  const applyTheme = async () => {
    if (!local.homeEnabled && !local.chatEnabled) {
      onNotify('请至少启用 Home 或 Chat 其中一个壁纸面', 'error');
      return;
    }
    if (!previewImageUrl && !recordedUploadId) {
      onNotify('请先在壁纸库选择一张壁纸，或同步当前桌面', 'error');
      return;
    }

    setBusy(true);
    try {
      if (local.mode === 'animated' && canAnimate) {
        const res = await onApplyAnimated({
          token: selectedItem?.token,
          title: selectedItem?.title || 'Animated Wallpaper',
          sourceUploadId: recordedUploadId || undefined,
          homeEnabled: local.homeEnabled,
          chatEnabled: local.chatEnabled,
          startSec: local.animStartSec,
          durationSec: local.animDurationSec,
          fps: local.animFps,
          width: local.animWidth,
          homeBlur: local.homeBlur,
          chatBlur: local.chatBlur,
          homeScrim: local.homeScrim,
          chatScrim: local.chatScrim,
          accentHex: local.autoAccent
            ? (capturedFrame?.accentHex || parseWeSchemeColor(selectedItem?.schemeColor) || local.accentHex)
            : local.accentHex,
          homeOpacity: local.homeOpacity,
          chatOpacity: local.chatOpacity,
          glassAlpha: local.glassAlpha,
        });
        setLastResult(res);
        onNotify('动态 WebP 壁纸已压制并写入原生主题！', 'success');
        return;
      }

      if (!previewImageUrl) {
        onNotify('缺少可用于静态烘焙的图片源', 'error');
        return;
      }

      const sourceImg = await loadImageCrossOrigin(previewImageUrl);
      const accentHex = local.autoAccent
        ? (capturedFrame?.accentHex || parseWeSchemeColor(selectedItem?.schemeColor) || extractDominantAccent(sourceImg))
        : local.accentHex;

      let homeUploadId: string | undefined;
      let chatUploadId: string | undefined;
      let homeExt = 'webp';
      let chatExt = 'webp';

      if (local.homeEnabled) {
        const bakedHome = await bakeToWebpBlob(sourceImg, {
          targetWidth: 1920,
          targetHeight: 1080,
          blurPx: local.homeBlur,
          scrimAlpha: local.homeScrim,
          focalX: local.focalX,
          focalY: local.focalY,
        });
        const up = await uploadBlobToLoopback(mediaOrigin, sessionToken, controlToken, bakedHome.blob, 'baked');
        homeUploadId = up.uploadId;
        homeExt = bakedHome.mime === 'image/jpeg' ? 'jpg' : 'webp';
      }

      if (local.chatEnabled) {
        const bakedChat = await bakeToWebpBlob(sourceImg, {
          targetWidth: 1440,
          targetHeight: 900,
          blurPx: local.chatBlur,
          scrimAlpha: local.chatScrim,
          focalX: local.focalX,
          focalY: local.focalY,
        });
        const up = await uploadBlobToLoopback(mediaOrigin, sessionToken, controlToken, bakedChat.blob, 'baked');
        chatUploadId = up.uploadId;
        chatExt = bakedChat.mime === 'image/jpeg' ? 'jpg' : 'webp';
      }

      const res = await onApplyStatic({
        token: desktopFallbackActive ? undefined : selectedItem?.token,
        title: desktopFallbackActive ? 'Windows Desktop Wallpaper' : (selectedItem?.title || 'Wallpaper'),
        homeUploadId,
        chatUploadId,
        homeExt,
        chatExt,
        accentHex,
        homeOpacity: local.homeOpacity,
        chatOpacity: local.chatOpacity,
        glassAlpha: local.glassAlpha,
        rendering: local.rendering,
        mode: 'static',
      });

      setLastResult(res);
      if (local.autoAccent && accentHex !== local.accentHex) {
        setLocal((prev) => ({ ...prev, accentHex }));
      }
      onNotify('已烘焙并写入「Wallpaper Engine Live」原生主题！', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '烘焙或应用失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  const formatSize = (bytes?: number | null) =>
    typeof bytes === 'number' ? `${(bytes / 1024).toFixed(0)} KiB` : '—';

  return (
    <div className="appearance-grid">
      <div className="stack">
        <div className="panel">
          <h3 className="panel-title">
            <span>输出模式</span>
            <span className="muted">
              {capturedFrame
                ? `来源：${capturedFrame.source} (${capturedFrame.width}×${capturedFrame.height})`
                : desktopFallbackActive
                  ? '来源：Windows 桌面壁纸'
                  : selectedItem
                    ? `来源：${selectedItem.title}`
                    : '未选择壁纸'}
            </span>
          </h3>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <button
              className={`chip ${local.mode === 'static' ? 'active' : ''}`}
              onClick={() => update({ mode: 'static' })}
            >
              静态高清 WebP（零依赖）
            </button>
            <button
              className={`chip ${local.mode === 'animated' ? 'active' : ''}`}
              onClick={() => update({ mode: 'animated' })}
              disabled={!ffmpeg.found}
            >
              动态循环 WebP（需 ffmpeg）
            </button>
          </div>
          {!ffmpeg.found && (
            <div className="muted" style={{ marginTop: 6 }}>
              当前未检测到 ffmpeg，已使用浏览器 Canvas 零依赖静态烘焙。如需动态 WebP，可在「轮播与设置」中配置 ffmpeg 路径。
            </div>
          )}
          {local.mode === 'animated' && ffmpeg.found && (
            <div style={{ marginTop: 10 }}>
              <div className="prop-row">
                <div className="prop-label"><span>起始时间 (s)</span><span>{local.animStartSec}s</span></div>
                <input
                  type="range" min={0} max={30} step={0.5}
                  value={local.animStartSec}
                  onChange={(e) => update({ animStartSec: Number(e.target.value) })}
                />
              </div>
              <div className="prop-row">
                <div className="prop-label"><span>循环时长 (s)</span><span>{local.animDurationSec}s</span></div>
                <input
                  type="range" min={2} max={8} step={1}
                  value={local.animDurationSec}
                  onChange={(e) => update({ animDurationSec: Number(e.target.value) })}
                />
              </div>
              <div className="row">
                <select className="select" value={local.animFps} onChange={(e) => update({ animFps: Number(e.target.value) })}>
                  <option value={10}>10 FPS</option>
                  <option value={12}>12 FPS</option>
                  <option value={15}>15 FPS</option>
                </select>
                <select className="select" value={local.animWidth} onChange={(e) => update({ animWidth: Number(e.target.value) })}>
                  <option value={960}>960p 宽度</option>
                  <option value={1280}>1280p 宽度</option>
                </select>
              </div>
            </div>
          )}
        </div>

        <div className="panel">
          <h3 className="panel-title">
            <span>Home 首页壁纸</span>
            <label className="row muted" style={{ cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={local.homeEnabled}
                onChange={(e) => update({ homeEnabled: e.target.checked })}
              />
              启用
            </label>
          </h3>
          <div className="prop-row">
            <div className="prop-label"><span>透明度 (opacity)</span><span>{local.homeOpacity.toFixed(2)}</span></div>
            <input type="range" min={0.1} max={1} step={0.02} value={local.homeOpacity} onChange={(e) => update({ homeOpacity: Number(e.target.value) })} />
          </div>
          <div className="prop-row">
            <div className="prop-label"><span>预烘焙模糊 (Blur)</span><span>{local.homeBlur}px</span></div>
            <input type="range" min={0} max={32} step={1} value={local.homeBlur} onChange={(e) => update({ homeBlur: Number(e.target.value) })} />
          </div>
          <div className="prop-row">
            <div className="prop-label"><span>暗化遮罩 (Scrim)</span><span>{Math.round(local.homeScrim * 100)}%</span></div>
            <input type="range" min={0} max={0.85} step={0.02} value={local.homeScrim} onChange={(e) => update({ homeScrim: Number(e.target.value) })} />
          </div>
        </div>

        <div className="panel">
          <h3 className="panel-title">
            <span>Chat 对话区壁纸</span>
            <label className="row muted" style={{ cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={local.chatEnabled}
                onChange={(e) => update({ chatEnabled: e.target.checked })}
              />
              启用
            </label>
          </h3>
          <div className="prop-row">
            <div className="prop-label"><span>透明度 (opacity)</span><span>{local.chatOpacity.toFixed(2)}</span></div>
            <input type="range" min={0.1} max={1} step={0.02} value={local.chatOpacity} onChange={(e) => update({ chatOpacity: Number(e.target.value) })} />
          </div>
          <div className="prop-row">
            <div className="prop-label"><span>预烘焙模糊 (Blur)</span><span>{local.chatBlur}px</span></div>
            <input type="range" min={0} max={32} step={1} value={local.chatBlur} onChange={(e) => update({ chatBlur: Number(e.target.value) })} />
          </div>
          <div className="prop-row">
            <div className="prop-label"><span>暗化遮罩 (Scrim)</span><span>{Math.round(local.chatScrim * 100)}%</span></div>
            <input type="range" min={0} max={0.85} step={0.02} value={local.chatScrim} onChange={(e) => update({ chatScrim: Number(e.target.value) })} />
          </div>
        </div>

        <div className="panel">
          <h3 className="panel-title">玻璃质感与强调色</h3>
          <div className="prop-row">
            <div className="prop-label"><span>玻璃卡面不透明度</span><span>{Math.round(local.glassAlpha * 100)}%</span></div>
            <input type="range" min={0.38} max={0.92} step={0.02} value={local.glassAlpha} onChange={(e) => update({ glassAlpha: Number(e.target.value) })} />
          </div>
          <div className="row-between" style={{ marginBottom: 8 }}>
            <label className="row" style={{ cursor: 'pointer' }}>
              <input type="checkbox" checked={local.autoAccent} onChange={(e) => update({ autoAccent: e.target.checked })} />
              <span>从壁纸自动提取强调色</span>
            </label>
            <input
              type="color"
              value={local.accentHex}
              disabled={local.autoAccent}
              onChange={(e) => update({ accentHex: e.target.value })}
            />
          </div>
          <div className="row-between">
            <span className="muted">渲染像素策略</span>
            <select className="select" value={local.rendering} onChange={(e) => update({ rendering: e.target.value as 'auto' | 'pixelated' })}>
              <option value="auto">平滑 (auto)</option>
              <option value="pixelated">像素锐利 (pixelated)</option>
            </select>
          </div>
          <div className="row" style={{ marginTop: 10 }}>
            <div className="prop-row" style={{ flex: 1, marginBottom: 0 }}>
              <div className="prop-label"><span>横向焦点</span><span>{Math.round(local.focalX * 100)}%</span></div>
              <input type="range" min={0} max={1} step={0.05} value={local.focalX} onChange={(e) => update({ focalX: Number(e.target.value) })} />
            </div>
            <div className="prop-row" style={{ flex: 1, marginBottom: 0 }}>
              <div className="prop-label"><span>纵向焦点</span><span>{Math.round(local.focalY * 100)}%</span></div>
              <input type="range" min={0} max={1} step={0.05} value={local.focalY} onChange={(e) => update({ focalY: Number(e.target.value) })} />
            </div>
          </div>
        </div>
      </div>

      <div className="preview-stack">
        <div className="surface-preview">
          {previewImageUrl && (
            <div
              className="surface-preview-bg"
              style={{
                backgroundImage: `url(${previewImageUrl})`,
                backgroundPosition: `${Math.round(local.focalX * 100)}% ${Math.round(local.focalY * 100)}%`,
                filter: `blur(${Math.round(local.homeBlur * 0.45)}px)`,
                opacity: local.homeEnabled ? local.homeOpacity : 0.1,
              }}
            />
          )}
          <div className="surface-preview-scrim" style={{ background: `rgba(11, 16, 32, ${local.homeScrim})` }} />
          <div className="surface-preview-ui">
            <span className="badge" style={{ alignSelf: 'flex-start' }}>HOME 预览</span>
            <div className="preview-pill" style={{ background: `rgba(15, 23, 42, ${local.glassAlpha})` }}>
              Good afternoon · 新建对话
            </div>
            <div className="preview-card" style={{ background: `rgba(15, 23, 42, ${local.glassAlpha})` }}>
              Ask Antigravity anything…
            </div>
          </div>
        </div>

        <div className="surface-preview">
          {previewImageUrl && (
            <div
              className="surface-preview-bg"
              style={{
                backgroundImage: `url(${previewImageUrl})`,
                backgroundPosition: `${Math.round(local.focalX * 100)}% ${Math.round(local.focalY * 100)}%`,
                filter: `blur(${Math.round(local.chatBlur * 0.45)}px)`,
                opacity: local.chatEnabled ? local.chatOpacity : 0.1,
              }}
            />
          )}
          <div className="surface-preview-scrim" style={{ background: `rgba(11, 16, 32, ${local.chatScrim})` }} />
          <div className="surface-preview-ui">
            <span className="badge" style={{ alignSelf: 'flex-start' }}>CHAT 预览</span>
            <div className="preview-card" style={{ background: `rgba(15, 23, 42, ${local.glassAlpha})`, alignSelf: 'flex-end', maxWidth: '78%' }}>
              帮我同步当前桌面壁纸
            </div>
            <div style={{ fontSize: 11, color: '#e5e9f0', textShadow: '0 1px 3px rgba(0,0,0,0.45)' }}>
              已按 WCAG AA 对比度校验前景与代码高亮配色。
            </div>
          </div>
        </div>

        <button className="btn btn-primary" style={{ padding: '10px 14px', fontSize: 13 }} disabled={busy} onClick={applyTheme}>
          {busy ? '正在烘焙并写入主题…' : '应用到 Antigravity 主界面'}
        </button>

        <div className="info-banner">
          写入目标：<code>Wallpaper Engine Live</code>（深浅双预设）。首次启用请在 <strong>Customizations → Wallpaper Engine → Themes</strong> 点击 <strong>Apply</strong>，随时可在 <strong>Settings → Appearance → Preset</strong> 切回 Default。
        </div>

        {(lastResult || activeWallpaper) && (
          <div className="panel">
            <h3 className="panel-title">当前生效状态</h3>
            <div className="muted">
              壁纸：{activeWallpaper?.title || '—'} · 模式：{activeWallpaper?.mode || 'static'}
            </div>
            <div className="muted" style={{ marginTop: 4 }}>
              Home：{formatSize(lastResult?.homeBytes ?? activeWallpaper?.homeBytes)} · Chat：{formatSize(lastResult?.chatBytes ?? activeWallpaper?.chatBytes)}
            </div>
            {lastResult?.contrastReport && (
              <div className="muted" style={{ marginTop: 6 }}>
                WCAG 对比度（深色正文/卡片）：<strong>{lastResult.contrastReport.dark?.fgOverCard}:1</strong> · 浅色：<strong>{lastResult.contrastReport.light?.fgOverCard}:1</strong>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
