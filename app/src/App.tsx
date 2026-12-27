import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppearancePanel } from './AppearancePanel';
import { LibraryView } from './LibraryView';
import { WebSandboxStage } from './WebSandboxStage';
import { WebWallStage } from './WebWallStage';
import type {
  AppearanceSettings,
  CapturedFrame,
  DesktopSyncInfo,
  FfmpegInfo,
  PluginSettings,
  StudioBootstrap,
  StudioTab,
  WallpaperItem,
  WallpaperPropertyDef,
} from './types';

interface McpAppClient {
  callServerTool(params: { name: string; arguments?: Record<string, unknown> }): Promise<{
    isError?: boolean;
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: unknown;
  }>;
}

interface Props {
  appClient: McpAppClient;
  initialBootstrap: StudioBootstrap | null;
}

function parseToolPayload<T>(res: { isError?: boolean; content?: Array<{ type: string; text?: string }>; structuredContent?: unknown }): T {
  const sc = res.structuredContent && typeof res.structuredContent === 'object'
    ? (res.structuredContent as Record<string, unknown>)
    : undefined;
  if (res.isError) {
    const msg = res.content?.find((c) => c.type === 'text')?.text
      || (sc?.error as string)
      || '工具调用失败';
    throw new Error(msg);
  }
  if (sc) return sc as unknown as T;
  const text = res.content?.find((c) => c.type === 'text')?.text;
  if (text) return JSON.parse(text) as T;
  return {} as T;
}

const DEFAULT_DESKTOP: DesktopSyncInfo = {
  source: 'none',
  weConfigFound: false,
  userKey: null,
  monitors: [],
  hasWindowsFallback: false,
};

export const StudioApp: React.FC<Props> = ({ appClient, initialBootstrap }) => {
  const [tab, setTab] = useState<StudioTab>(initialBootstrap?.initialView || 'library');
  const [mediaOrigin, setMediaOrigin] = useState(initialBootstrap?.mediaOrigin || '');
  const [sessionToken, setSessionToken] = useState(initialBootstrap?.sessionToken || '');
  const [controlToken, setControlToken] = useState(initialBootstrap?.controlToken || '');
  const [settings, setSettings] = useState<PluginSettings | null>(initialBootstrap?.settings || null);
  const [desktop, setDesktop] = useState<DesktopSyncInfo>(initialBootstrap?.desktop || DEFAULT_DESKTOP);
  const [ffmpeg, setFfmpeg] = useState<FfmpegInfo>(initialBootstrap?.ffmpeg || { found: false, version: null, path: null });
  const [items, setItems] = useState<WallpaperItem[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [loadingList, setLoadingList] = useState(true);
  const [search, setSearch] = useState(initialBootstrap?.initialQuery || '');
  const [filterType, setFilterType] = useState('all');

  const [selectedItem, setSelectedItem] = useState<WallpaperItem | null>(null);
  const [selectedProps, setSelectedProps] = useState<Record<string, WallpaperPropertyDef>>({});
  const [selectedRawProject, setSelectedRawProject] = useState<unknown>(null);
  const [selectedOverrides, setSelectedOverrides] = useState<Record<string, unknown>>({});
  const [capturedFrame, setCapturedFrame] = useState<CapturedFrame | null>(null);
  const [recordedUploadId, setRecordedUploadId] = useState<string | null>(null);
  const [desktopFallbackActive, setDesktopFallbackActive] = useState(false);

  const [newFolder, setNewFolder] = useState('');
  const [ffmpegInput, setFfmpegInput] = useState(initialBootstrap?.settings?.ffmpegPath || '');
  const [toast, setToast] = useState<{ msg: string; type: 'info' | 'success' | 'error' } | null>(null);
  const toastTimer = useRef<number | null>(null);

  const notify = useCallback((msg: string, type: 'info' | 'success' | 'error' = 'info') => {
    setToast({ msg, type });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 4000);
  }, []);

  const callTool = useCallback(
    async <T,>(name: string, args: Record<string, unknown> = {}): Promise<T> => {
      const res = await appClient.callServerTool({ name, arguments: args });
      return parseToolPayload<T>(res);
    },
    [appClient],
  );

  const loadList = useCallback(
    async (opts: { q?: string; type?: string; rescan?: boolean } = {}) => {
      setLoadingList(true);
      try {
        const res = await callTool<{
          items: WallpaperItem[];
          counts: Record<string, number>;
          mediaOrigin: string;
          sessionToken: string;
        }>('list_wallpapers', {
          search: opts.q ?? search,
          type: opts.type ?? filterType,
          rescan: Boolean(opts.rescan),
          limit: 300,
        });
        setItems(res.items || []);
        setCounts(res.counts || {});
        if (res.mediaOrigin) setMediaOrigin(res.mediaOrigin);
        if (res.sessionToken) setSessionToken(res.sessionToken);
      } catch (err) {
        notify(err instanceof Error ? err.message : '加载壁纸库失败', 'error');
      } finally {
        setLoadingList(false);
      }
    },
    [callTool, search, filterType, notify],
  );

  // Sync from incoming toolResult bootstrap
  useEffect(() => {
    if (!initialBootstrap) return;
    setMediaOrigin(initialBootstrap.mediaOrigin);
    setSessionToken(initialBootstrap.sessionToken);
    if (initialBootstrap.controlToken) setControlToken(initialBootstrap.controlToken);
    setSettings(initialBootstrap.settings);
    setDesktop(initialBootstrap.desktop);
    setFfmpeg(initialBootstrap.ffmpeg);
    setFfmpegInput(initialBootstrap.settings.ffmpegPath || '');
    if (initialBootstrap.initialView) setTab(initialBootstrap.initialView);
    if (initialBootstrap.initialQuery) setSearch(initialBootstrap.initialQuery);
  }, [initialBootstrap]);

  // Initial load on mount
  useEffect(() => {
    (async () => {
      if (!initialBootstrap) {
        try {
          const boot = await callTool<StudioBootstrap>('get_settings');
          setMediaOrigin(boot.mediaOrigin);
          setSessionToken(boot.sessionToken);
          if (boot.controlToken) setControlToken(boot.controlToken);
          setSettings(boot.settings);
          setDesktop(boot.desktop);
          setFfmpeg(boot.ffmpeg);
          setFfmpegInput(boot.settings.ffmpegPath || '');
        } catch (err) {
          notify(err instanceof Error ? err.message : '读取设置失败', 'error');
        }
      }
      await loadList();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSelectItem = useCallback(
    async (item: WallpaperItem, openStage: boolean) => {
      setSelectedItem(item);
      setCapturedFrame(null);
      setRecordedUploadId(null);
      setDesktopFallbackActive(false);
      if (openStage) setTab('stage');
      try {
        const res = await callTool<{
          properties: Record<string, WallpaperPropertyDef>;
          rawProject: unknown;
          overrides: Record<string, unknown>;
        }>('get_wallpaper_props', { token: item.token });
        setSelectedProps(res.properties || {});
        setSelectedRawProject(res.rawProject || null);
        setSelectedOverrides(res.overrides || {});
      } catch {
        setSelectedProps({});
        setSelectedRawProject(null);
        setSelectedOverrides({});
      }
    },
    [callTool],
  );

  const handleSaveProps = useCallback(
    async (token: string, values: Record<string, unknown>) => {
      await callTool('save_wallpaper_props', { token, values });
      setSelectedOverrides((prev) => ({ ...prev, ...values }));
    },
    [callTool],
  );

  const saveSettingsPatch = useCallback(
    async (patch: Record<string, unknown>, rescan = false) => {
      const res = await callTool<{ settings: PluginSettings }>('save_settings', { patch, rescan });
      setSettings(res.settings);
      if (rescan) await loadList();
    },
    [callTool, loadList],
  );

  const handleToggleFavorite = async (token: string) => {
    if (!settings) return;
    const set = new Set(settings.favorites);
    if (set.has(token)) set.delete(token);
    else set.add(token);
    await saveSettingsPatch({ favorites: [...set] });
    await loadList();
  };

  const handleToggleHidden = async (token: string) => {
    if (!settings) return;
    const set = new Set(settings.hidden);
    if (set.has(token)) set.delete(token);
    else set.add(token);
    await saveSettingsPatch({ hidden: [...set] });
    await loadList();
  };

  const handleTogglePlaylist = async (token: string) => {
    if (!settings) return;
    const exists = settings.rotation.playlist.includes(token);
    const res = await callTool<{ rotation: PluginSettings['rotation'] }>('manage_rotation', {
      action: exists ? 'remove' : 'add',
      token,
    });
    setSettings((prev) => (prev ? { ...prev, rotation: res.rotation } : prev));
    notify(exists ? '已从轮播列表移除' : '已加入轮播列表', 'info');
  };

  const handleSyncDesktop = async () => {
    try {
      const res = await callTool<DesktopSyncInfo>('sync_current_desktop', { rescan: false });
      setDesktop(res);
      if (res.monitors[0]?.item) {
        notify(`已同步当前桌面壁纸：${res.monitors[0].item.title}`, 'success');
      } else if (res.hasWindowsFallback) {
        notify('未命中 WE 配置，已切换至 Windows 桌面壁纸回退源', 'info');
      } else {
        notify('未检测到当前桌面壁纸', 'error');
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : '同步失败', 'error');
    }
  };

  const itemTitleMap = useMemo(() => {
    const map = new Map<string, WallpaperItem>();
    for (const it of items) map.set(it.token, it);
    return map;
  }, [items]);

  const exportPresetJson = () => {
    if (!settings) return;
    const cleanLive = settings.live && typeof settings.live === 'object' ? { ...settings.live } : undefined;
    if (cleanLive) delete cleanLive.activeToken;
    const snapshot = {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      appearance: settings.appearance,
      ...(cleanLive ? { live: cleanLive } : {}),
      rotation: {
        enabled: settings.rotation.enabled,
        intervalMinutes: settings.rotation.intervalMinutes,
        shuffle: settings.rotation.shuffle,
        playlist: settings.rotation.playlist,
      },
    };
    const payload = JSON.stringify(snapshot, null, 2);
    const blob = new Blob([payload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'agy-wallpaper-preset.json';
    a.click();
    URL.revokeObjectURL(url);
    notify('完整预设快照 JSON 已导出', 'success');
  };

  const importPresetJson = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as {
        schemaVersion?: number;
        appearance?: Partial<AppearanceSettings>;
        live?: Record<string, unknown>;
        rotation?: Partial<PluginSettings['rotation']>;
      };
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        notify('预设 JSON 必须是对象', 'error');
        return;
      }
      if (parsed.schemaVersion !== undefined && parsed.schemaVersion !== 1) {
        notify(`不支持的预设版本 schemaVersion=${String(parsed.schemaVersion)}`, 'error');
        return;
      }
      const patch: Record<string, unknown> = {};
      if (parsed.appearance && typeof parsed.appearance === 'object' && !Array.isArray(parsed.appearance)) {
        patch.appearance = parsed.appearance;
      }
      if (parsed.live && typeof parsed.live === 'object' && !Array.isArray(parsed.live)) {
        const cleanLive = { ...parsed.live };
        delete cleanLive.activeToken;
        patch.live = cleanLive;
      }
      if (parsed.rotation && typeof parsed.rotation === 'object' && !Array.isArray(parsed.rotation)) {
        const cleanRot: Record<string, unknown> = {};
        if (typeof parsed.rotation.enabled === 'boolean') cleanRot.enabled = parsed.rotation.enabled;
        if (typeof parsed.rotation.intervalMinutes === 'number') cleanRot.intervalMinutes = parsed.rotation.intervalMinutes;
        if (typeof parsed.rotation.shuffle === 'boolean') cleanRot.shuffle = parsed.rotation.shuffle;
        if (Array.isArray(parsed.rotation.playlist)) cleanRot.playlist = parsed.rotation.playlist;
        if (Object.keys(cleanRot).length > 0) patch.rotation = cleanRot;
      }
      if (Object.keys(patch).length === 0) {
        notify('预设 JSON 中没有有效的 appearance / live / rotation 字段', 'error');
        return;
      }
      await saveSettingsPatch(patch);
      const summary = Object.keys(patch).join(' + ');
      notify(`已导入预设快照 (${summary})`, 'success');
    } catch (err) {
      notify(err instanceof Error ? `预设导入失败：${err.message}` : '预设 JSON 格式无效', 'error');
    }
  };

  return (
    <div className="studio-shell">
      <header className="studio-header">
        <div className="studio-brand">
          <span className="studio-brand-dot" />
          <span>Wallpaper Engine</span>
        </div>
        <nav className="studio-tabs">
          <button className={`tab-btn ${tab === 'library' ? 'active' : ''}`} onClick={() => setTab('library')}>
            壁纸库 ({counts.all ?? items.length})
          </button>
          <button className={`tab-btn ${tab === 'stage' ? 'active' : ''}`} onClick={() => setTab('stage')}>
            实时舞台
          </button>
          <button className={`tab-btn ${tab === 'appearance' ? 'active' : ''}`} onClick={() => setTab('appearance')}>
            外观与烘焙
          </button>
          <button className={`tab-btn ${tab === 'rotation' ? 'active' : ''}`} onClick={() => setTab('rotation')}>
            轮播与设置
          </button>
        </nav>
      </header>

      <main className="studio-body">
        {!settings && tab !== 'stage' && (
          <div className="empty-state">正在加载本机壁纸库与配置…</div>
        )}

        {tab === 'library' && settings && (
          <LibraryView
            items={items}
            counts={counts}
            selectedToken={selectedItem?.token || null}
            mediaOrigin={mediaOrigin}
            sessionToken={sessionToken}
            controlToken={controlToken}
            desktop={desktop}
            rotationPlaylist={settings.rotation.playlist}
            loading={loadingList}
            onSelect={handleSelectItem}
            onSearchChange={(q) => {
              setSearch(q);
              loadList({ q });
            }}
            onFilterChange={(t) => {
              setFilterType(t);
              loadList({ type: t });
            }}
            onToggleFavorite={handleToggleFavorite}
            onToggleHidden={handleToggleHidden}
            onTogglePlaylist={handleTogglePlaylist}
            onRescan={() => loadList({ rescan: true })}
            onSyncDesktop={handleSyncDesktop}
            onUseDesktopFallback={() => {
              setSelectedItem(null);
              setCapturedFrame(null);
              setDesktopFallbackActive(true);
              setTab('appearance');
            }}
            onImportLocal={async (title, filename, uploadId) => {
              const res = await callTool<{ item: WallpaperItem | null }>('import_local_wallpaper', { title, filename, uploadId });
              await loadList();
              if (res.item) handleSelectItem(res.item, true);
            }}
            onNotify={notify}
          />
        )}

        {tab === 'stage' && (
          !selectedItem ? (
            <div className="empty-state">
              <div style={{ marginBottom: 10 }}>请先在壁纸库选择一张壁纸，或同步当前桌面壁纸。</div>
              <button className="btn btn-primary" onClick={() => setTab('library')}>前往壁纸库</button>
            </div>
          ) : selectedItem.type === 'web' ? (
            <WebSandboxStage
              item={selectedItem}
              mediaOrigin={mediaOrigin}
              sessionToken={sessionToken}
              controlToken={controlToken}
              properties={selectedProps}
              propOverrides={selectedOverrides}
              onSaveProps={handleSaveProps}
              onFrameCaptured={(frame, go) => {
                setCapturedFrame(frame);
                if (go) setTab('appearance');
              }}
              onUploadCustomCover={async (token, uploadId) => callTool('save_custom_cover', { token, uploadId })}
              onNotify={notify}
            />
          ) : (
            <WebWallStage
              item={selectedItem}
              mediaOrigin={mediaOrigin}
              sessionToken={sessionToken}
              controlToken={controlToken}
              ffmpeg={ffmpeg}
              properties={selectedProps}
              rawProject={selectedRawProject}
              propOverrides={selectedOverrides}
              onSaveProps={handleSaveProps}
              onExtractFallback={async (token) => callTool('extract_fallback_media', { token })}
              onFrameCaptured={(frame, go) => {
                setCapturedFrame(frame);
                if (go) setTab('appearance');
              }}
              onRecordedWebm={(uploadId) => {
                setRecordedUploadId(uploadId);
                setTab('appearance');
              }}
              onCustomCoverUploaded={() => loadList()}
              onUploadCustomCover={async (token, uploadId) => callTool('save_custom_cover', { token, uploadId })}
              onNotify={notify}
            />
          )
        )}

        {tab === 'appearance' && settings && (
          <AppearancePanel
            selectedItem={selectedItem}
            capturedFrame={capturedFrame}
            recordedUploadId={recordedUploadId}
            desktopFallbackActive={desktopFallbackActive}
            mediaOrigin={mediaOrigin}
            sessionToken={sessionToken}
            controlToken={controlToken}
            appearance={settings.appearance}
            ffmpeg={ffmpeg}
            activeWallpaper={settings.activeWallpaper}
            onSaveAppearance={(patch) => saveSettingsPatch({ appearance: patch })}
            onApplyStatic={async (payload) => {
              const res = await callTool<{ ok?: boolean; homeBytes?: number; chatBytes?: number; contrastReport?: Record<string, Record<string, number>> }>('apply_baked_wallpaper', payload);
              const boot = await callTool<StudioBootstrap>('get_settings');
              setSettings(boot.settings);
              return res;
            }}
            onApplyAnimated={async (payload) => {
              const res = await callTool<{ ok?: boolean; homeBytes?: number; chatBytes?: number; contrastReport?: Record<string, Record<string, number>> }>('bake_video_wallpaper', payload);
              const boot = await callTool<StudioBootstrap>('get_settings');
              setSettings(boot.settings);
              setRecordedUploadId(null);
              return res;
            }}
            onNotify={notify}
          />
        )}

        {tab === 'rotation' && settings && (
          <div className="stack">
            <div className="panel">
              <h3 className="panel-title">
                <span>自动轮播</span>
                <label className="row muted" style={{ cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={settings.rotation.enabled}
                    onChange={async (e) => {
                      const res = await callTool<{ rotation: PluginSettings['rotation'] }>('manage_rotation', {
                        action: 'toggle',
                        enabled: e.target.checked,
                      });
                      setSettings((prev) => (prev ? { ...prev, rotation: res.rotation } : prev));
                    }}
                  />
                  启用定时轮播
                </label>
              </h3>
              <div className="row" style={{ flexWrap: 'wrap', marginBottom: 10 }}>
                <span className="muted">切换间隔</span>
                <select
                  className="select"
                  value={settings.rotation.intervalMinutes}
                  onChange={async (e) => {
                    const res = await callTool<{ rotation: PluginSettings['rotation'] }>('manage_rotation', {
                      action: 'configure',
                      intervalMinutes: Number(e.target.value),
                    });
                    setSettings((prev) => (prev ? { ...prev, rotation: res.rotation } : prev));
                  }}
                >
                  <option value={5}>5 分钟</option>
                  <option value={15}>15 分钟</option>
                  <option value={30}>30 分钟</option>
                  <option value={60}>60 分钟</option>
                  <option value={180}>3 小时</option>
                </select>
                <label className="chip">
                  <input
                    type="checkbox"
                    checked={settings.rotation.shuffle}
                    onChange={async (e) => {
                      const res = await callTool<{ rotation: PluginSettings['rotation'] }>('manage_rotation', {
                        action: 'configure',
                        shuffle: e.target.checked,
                      });
                      setSettings((prev) => (prev ? { ...prev, rotation: res.rotation } : prev));
                    }}
                  />
                  随机顺序
                </label>
                <button
                  className="btn btn-primary"
                  onClick={async () => {
                    try {
                      const res = await callTool<{ rotated: boolean; title?: string; reason?: string; rotation: PluginSettings['rotation'] }>('manage_rotation', { action: 'next' });
                      setSettings((prev) => (prev ? { ...prev, rotation: res.rotation } : prev));
                      if (res.rotated) notify(`已切换至：${res.title}`, 'success');
                      else notify(res.reason || '未切换', 'error');
                    } catch (err) {
                      notify(err instanceof Error ? err.message : '轮播切换失败', 'error');
                    }
                  }}
                >
                  立即切换下一张
                </button>
              </div>
              <div className="muted" style={{ marginBottom: 6 }}>播放列表 ({settings.rotation.playlist.length} 张)：</div>
              {settings.rotation.playlist.length === 0 ? (
                <div className="muted">尚未加入任何壁纸，可在壁纸库卡片右上角点击「+」加入。</div>
              ) : (
                <div className="stack" style={{ gap: 6 }}>
                  {settings.rotation.playlist.map((tok) => {
                    const it = itemTitleMap.get(tok);
                    return (
                      <div key={tok} className="row-between" style={{ padding: '4px 8px', background: 'var(--we-bg-3)', borderRadius: 6 }}>
                        <span>{it ? it.title : tok}</span>
                        <button className="btn btn-sm" onClick={() => handleTogglePlaylist(tok)}>移除</button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="panel">
              <h3 className="panel-title">ffmpeg 动态 WebP 转码（可选）</h3>
              <div className={ffmpeg.found ? 'info-banner' : 'warn-banner'} style={{ marginBottom: 8 }}>
                {ffmpeg.found
                  ? `已就绪：${ffmpeg.version || ffmpeg.path}`
                  : '未检测到 ffmpeg。静态高清 WebP 烘焙不受影响；如需压制 4–6s 动态循环 WebP，请安装 ffmpeg 或手动填写可执行文件路径。'}
              </div>
              <div className="row">
                <input
                  className="input"
                  style={{ flex: 1 }}
                  placeholder="例如 C:\\ffmpeg\\bin\\ffmpeg.exe"
                  value={ffmpegInput}
                  onChange={(e) => setFfmpegInput(e.target.value)}
                />
                <button
                  className="btn btn-primary"
                  onClick={async () => {
                    const res = await callTool<FfmpegInfo>('probe_ffmpeg', { pathOverride: ffmpegInput });
                    setFfmpeg(res);
                    notify(res.found ? 'ffmpeg 检测成功' : '未在该路径找到可用的 ffmpeg', res.found ? 'success' : 'error');
                  }}
                >
                  探测并保存
                </button>
              </div>
            </div>

            <div className="panel">
              <h3 className="panel-title">自定义扫描目录</h3>
              <div className="row" style={{ marginBottom: 8 }}>
                <input
                  className="input"
                  style={{ flex: 1 }}
                  placeholder="输入本地壁纸目录绝对路径"
                  value={newFolder}
                  onChange={(e) => setNewFolder(e.target.value)}
                />
                <button
                  className="btn"
                  onClick={async () => {
                    const trimmed = newFolder.trim();
                    if (!trimmed) return;
                    const next = [...new Set([...settings.customFolders, trimmed])];
                    await saveSettingsPatch({ customFolders: next }, true);
                    setNewFolder('');
                    notify('已添加自定义目录并重新扫描', 'success');
                  }}
                >
                  添加
                </button>
              </div>
              {settings.customFolders.length === 0 ? (
                <div className="muted">当前仅扫描 Steam / Wallpaper Engine 默认目录。</div>
              ) : (
                settings.customFolders.map((dir) => (
                  <div key={dir} className="row-between" style={{ padding: '4px 8px', background: 'var(--we-bg-3)', borderRadius: 6, marginBottom: 4 }}>
                    <span style={{ wordBreak: 'break-all', fontSize: 11 }}>{dir}</span>
                    <button
                      className="btn btn-sm"
                      onClick={() => saveSettingsPatch({ customFolders: settings.customFolders.filter((d) => d !== dir) }, true)}
                    >
                      删除
                    </button>
                  </div>
                ))
              )}
            </div>

            <div className="panel">
              <h3 className="panel-title">预设导入 / 导出</h3>
              <div className="row">
                <button className="btn" onClick={exportPresetJson}>导出参数 JSON</button>
                <label className="btn" style={{ cursor: 'pointer' }}>
                  导入参数 JSON
                  <input type="file" accept="application/json" hidden onChange={importPresetJson} />
                </label>
                {settings.hidden.length > 0 && (
                  <button
                    className="btn"
                    onClick={async () => {
                      await saveSettingsPatch({ hidden: [] });
                      await loadList();
                      notify('已恢复所有隐藏壁纸', 'info');
                    }}
                  >
                    恢复隐藏项 ({settings.hidden.length})
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </main>

      {toast && (
        <div className={`studio-toast ${toast.type}`}>
          {toast.msg}
        </div>
      )}
    </div>
  );
};
