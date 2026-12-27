import React, { useEffect, useRef, useState } from 'react';
import { extractDominantAccent, loadImageCrossOrigin, parseWeSchemeColor, uploadBlobToLoopback } from './baker';
import type { CapturedFrame, WallpaperItem, WallpaperPropertyDef } from './types';

interface Props {
  item: WallpaperItem;
  mediaOrigin: string;
  sessionToken: string;
  controlToken: string;
  properties: Record<string, WallpaperPropertyDef>;
  propOverrides: Record<string, unknown>;
  onSaveProps: (token: string, values: Record<string, unknown>) => Promise<void>;
  onFrameCaptured: (frame: CapturedFrame, goToAppearance?: boolean) => void;
  onUploadCustomCover: (token: string, uploadId: string) => Promise<{ previewUrl?: string }>;
  onNotify: (msg: string, type?: 'info' | 'success' | 'error') => void;
}

export const WebSandboxStage: React.FC<Props> = ({
  item,
  mediaOrigin,
  sessionToken,
  controlToken,
  properties,
  propOverrides,
  onSaveProps,
  onFrameCaptured,
  onUploadCustomCover,
  onNotify,
}) => {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const coverInputRef = useRef<HTMLInputElement | null>(null);
  const [paused, setPaused] = useState(false);
  const [propValues, setPropValues] = useState<Record<string, unknown>>({});

  const entry = item.entryFile || 'index.html';
  const webUrl = `${mediaOrigin}/${sessionToken}/web-files/${item.token}/${encodeURI(entry)}`;
  const previewUrl = `${mediaOrigin}/${sessionToken}/preview/${item.token}`;

  useEffect(() => {
    const init: Record<string, unknown> = {};
    for (const def of Object.values(properties)) {
      init[def.key] = propOverrides[def.key] !== undefined ? propOverrides[def.key] : def.value;
    }
    setPropValues(init);
  }, [item.token, properties, propOverrides]);

  const sendToIframe = (payload: Record<string, unknown>) => {
    iframeRef.current?.contentWindow?.postMessage(payload, '*');
  };

  useEffect(() => {
    const onMsg = (ev: MessageEvent) => {
      if (ev.data && ev.data.type === 'we:ready') {
        const formatted: Record<string, { value: unknown }> = {};
        for (const [k, v] of Object.entries(propValues)) {
          formatted[k] = { value: v };
        }
        sendToIframe({ type: 'we:properties', properties: formatted });
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [propValues]);

  const togglePause = () => {
    const next = !paused;
    setPaused(next);
    sendToIframe({ type: 'we:pause', paused: next });
  };

  const handlePropChange = (key: string, value: unknown) => {
    setPropValues((prev) => ({ ...prev, [key]: value }));
    sendToIframe({ type: 'we:properties', properties: { [key]: { value } } });
    onSaveProps(item.token, { [key]: value }).catch(() => {});
  };

  const usePreviewForBake = async () => {
    try {
      const img = await loadImageCrossOrigin(previewUrl);
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(img, 0, 0);
      const accentHex = parseWeSchemeColor(item.schemeColor) || extractDominantAccent(img);
      onFrameCaptured({
        source: 'preview',
        dataUrl: canvas.toDataURL('image/png'),
        width: img.naturalWidth,
        height: img.naturalHeight,
        accentHex,
      }, true);
      onNotify('已使用预览图进入外观烘焙', 'success');
    } catch {
      onNotify('无法读取预览图，请先上传自定义截屏', 'error');
    }
  };

  const handleCoverUpload = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    try {
      const up = await uploadBlobToLoopback(mediaOrigin, sessionToken, controlToken, file, 'baked');
      await onUploadCustomCover(item.token, up.uploadId);
      const url = URL.createObjectURL(file);
      const img = await loadImageCrossOrigin(url);
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      c.getContext('2d')?.drawImage(img, 0, 0);
      const dataUrl = c.toDataURL('image/png');
      const accentHex = parseWeSchemeColor(item.schemeColor) || extractDominantAccent(img);
      URL.revokeObjectURL(url);
      onFrameCaptured({ source: 'custom', dataUrl, width: img.naturalWidth, height: img.naturalHeight, accentHex }, true);
      onNotify('自定义截屏已保存并送往烘焙', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '上传失败', 'error');
    }
  };

  const propList = Object.values(properties).sort((a, b) => (a.order ?? 9999) - (b.order ?? 9999));

  return (
    <div className="stage-layout">
      <div className="stage-viewport-wrap">
        <div className="stage-viewport">
          <iframe
            ref={iframeRef}
            src={webUrl}
            sandbox="allow-scripts"
            title={item.title}
            allow="autoplay"
          />
          <div className="stage-status-bar">
            <span className="stage-pill">隔离沙箱运行 (sandbox=&quot;allow-scripts&quot;)</span>
            <span className="stage-pill">WEB</span>
          </div>
        </div>

        <div className="stage-controls">
          <button className="btn" onClick={togglePause}>{paused ? '继续' : '暂停'}</button>
          <button className="btn btn-primary" onClick={usePreviewForBake}>使用预览图去烘焙</button>
          <input ref={coverInputRef} type="file" accept="image/*" hidden onChange={handleCoverUpload} />
          <button className="btn" onClick={() => coverInputRef.current?.click()}>上传自定义截屏</button>
        </div>

        <div className="info-banner">
          安全说明：Web 壁纸以严格沙箱（无 <code>allow-same-origin</code>）运行，浏览器禁止父页面直接读取其像素。烘焙主界面主题时会使用预览图或你手动上传的截屏。
        </div>
      </div>

      <div className="stage-sidebar">
        <div className="panel">
          <h3 className="panel-title">Web 壁纸属性</h3>
          {propList.length === 0 ? (
            <div className="muted">未声明可配置属性。</div>
          ) : (
            propList.slice(0, 20).map((def) => {
              const val = propValues[def.key] ?? def.value;
              if (def.type === 'bool') {
                return (
                  <label key={def.key} className="row-between" style={{ marginBottom: 8 }}>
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
                return (
                  <div key={def.key} className="prop-row">
                    <div className="prop-label">
                      <span>{def.text}</span>
                      <span>{String(val ?? '')}</span>
                    </div>
                    <input
                      type="range"
                      min={def.min ?? 0}
                      max={def.max ?? 100}
                      step={def.step ?? 1}
                      value={Number(val ?? def.min ?? 0)}
                      onChange={(e) => handlePropChange(def.key, Number(e.target.value))}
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
