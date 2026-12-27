import React, { useMemo, useRef, useState } from 'react';
import { uploadBlobToLoopback } from './baker';
import type { DesktopSyncInfo, WallpaperItem } from './types';

interface Props {
  items: WallpaperItem[];
  counts: Record<string, number>;
  selectedToken: string | null;
  mediaOrigin: string;
  sessionToken: string;
  controlToken: string;
  desktop: DesktopSyncInfo;
  rotationPlaylist: string[];
  loading: boolean;
  onSelect: (item: WallpaperItem, openStage: boolean) => void;
  onSearchChange: (q: string) => void;
  onFilterChange: (type: string) => void;
  onToggleFavorite: (token: string) => void;
  onToggleHidden: (token: string) => void;
  onTogglePlaylist: (token: string) => void;
  onRescan: () => void;
  onSyncDesktop: () => Promise<void>;
  onUseDesktopFallback: () => void;
  onImportLocal: (title: string, filename: string, uploadId: string) => Promise<void>;
  onNotify: (msg: string, type?: 'info' | 'success' | 'error') => void;
}

const FILTERS = [
  { id: 'all', label: '全部' },
  { id: 'favorites', label: '收藏' },
  { id: 'scene', label: 'Scene' },
  { id: 'video', label: 'Video' },
  { id: 'web', label: 'Web' },
  { id: 'picture', label: '图片' },
  { id: 'local', label: '本地' },
];

export const LibraryView: React.FC<Props> = ({
  items,
  counts,
  selectedToken,
  mediaOrigin,
  sessionToken,
  controlToken,
  desktop,
  rotationPlaylist,
  loading,
  onSelect,
  onSearchChange,
  onFilterChange,
  onToggleFavorite,
  onToggleHidden,
  onTogglePlaylist,
  onRescan,
  onSyncDesktop,
  onUseDesktopFallback,
  onImportLocal,
  onNotify,
}) => {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [selectedMonitor, setSelectedMonitor] = useState(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const playlistSet = useMemo(() => new Set(rotationPlaylist), [rotationPlaylist]);

  const handleImport = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    try {
      const up = await uploadBlobToLoopback(mediaOrigin, sessionToken, controlToken, file, 'media');
      await onImportLocal(file.name.replace(/\.[^.]+$/, ''), file.name, up.uploadId);
      onNotify(`已导入本地壁纸：${file.name}`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '导入失败', 'error');
    }
  };

  const activeMonitor = desktop.monitors[selectedMonitor] || desktop.monitors[0] || null;

  return (
    <div className="stack">
      <div className="library-toolbar">
        <input
          className="input"
          placeholder="搜索标题、工坊 ID 或标签…"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            onSearchChange(e.target.value);
          }}
        />
        {desktop.monitors.length > 1 && (
          <select
            className="select"
            value={selectedMonitor}
            onChange={(e) => setSelectedMonitor(Number(e.target.value))}
          >
            {desktop.monitors.map((m, idx) => (
              <option key={m.monitor} value={idx}>{m.monitor}</option>
            ))}
          </select>
        )}
        <button
          className="btn btn-primary"
          onClick={async () => {
            await onSyncDesktop();
            if (activeMonitor?.item) {
              onSelect(activeMonitor.item, true);
            } else if (desktop.hasWindowsFallback) {
              onUseDesktopFallback();
            }
          }}
        >
          一键同步当前桌面
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,video/mp4,video/webm"
          hidden
          onChange={handleImport}
        />
        <button className="btn" onClick={() => fileInputRef.current?.click()}>
          导入本地
        </button>
        <button className="btn" onClick={onRescan}>
          重新扫描
        </button>
      </div>

      {activeMonitor?.item && (
        <div className="info-banner row-between">
          <span>
            当前桌面 ({activeMonitor.monitor})：<strong>{activeMonitor.item.title}</strong> ({activeMonitor.item.type})
          </span>
          <button className="btn btn-sm" onClick={() => onSelect(activeMonitor.item!, true)}>
            打开舞台
          </button>
        </div>
      )}

      <div className="filter-row">
        {FILTERS.map((f) => {
          const count = counts[f.id];
          return (
            <button
              key={f.id}
              className={`chip ${filter === f.id ? 'active' : ''}`}
              onClick={() => {
                setFilter(f.id);
                onFilterChange(f.id);
              }}
            >
              {f.label}
              {typeof count === 'number' && f.id !== 'local' ? ` (${count})` : ''}
            </button>
          );
        })}
      </div>

      {loading ? (
        <div className="empty-state">正在扫描本机 Wallpaper Engine 壁纸库…</div>
      ) : items.length === 0 ? (
        <div className="empty-state">
          没有匹配的壁纸。你可以在「轮播与设置」中添加自定义目录，或点击「导入本地」。
        </div>
      ) : (
        <div className="wallpaper-grid">
          {items.map((item) => {
            const thumbUrl = `${mediaOrigin}/${sessionToken}/preview/${item.token}`;
            const inPlaylist = playlistSet.has(item.token);
            return (
              <div
                key={item.token}
                className={`wp-card ${selectedToken === item.token ? 'selected' : ''}`}
                onClick={() => onSelect(item, true)}
              >
                <div className="wp-thumb">
                  {item.hasPreview ? (
                    <img src={thumbUrl} alt={item.title} loading="lazy" />
                  ) : (
                    <div className="muted" style={{ padding: 20, textAlign: 'center' }}>无预览图</div>
                  )}
                  <div className="wp-thumb-badges">
                    <span className={`badge badge-${item.type}`}>{item.type}</span>
                    {item.sceneEntryType === 'loose' && <span className="badge">源码</span>}
                  </div>
                  <div className="wp-thumb-actions" onClick={(e) => e.stopPropagation()}>
                    <button
                      className={`icon-btn ${item.favorite ? 'fav' : ''}`}
                      title={item.favorite ? '取消收藏' : '收藏'}
                      onClick={() => onToggleFavorite(item.token)}
                    >
                      {item.favorite ? '★' : '☆'}
                    </button>
                    <button
                      className="icon-btn"
                      title={inPlaylist ? '移出轮播' : '加入轮播'}
                      onClick={() => onTogglePlaylist(item.token)}
                      style={inPlaylist ? { color: '#38bdf8' } : undefined}
                    >
                      {inPlaylist ? '✓' : '+'}
                    </button>
                    <button
                      className="icon-btn"
                      title="隐藏"
                      onClick={() => onToggleHidden(item.token)}
                    >
                      ×
                    </button>
                  </div>
                </div>
                <div className="wp-meta">
                  <div className="wp-title" title={item.title}>{item.title}</div>
                  <div className="wp-sub">
                    <span>{item.workshopId ? `ID ${item.workshopId}` : item.source}</span>
                    {item.hasProperties && <span>可调参</span>}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
