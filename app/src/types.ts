export type WallpaperType = 'scene' | 'video' | 'web' | 'picture' | 'preset';

export interface WallpaperItem {
  token: string;
  title: string;
  type: WallpaperType;
  source: string;
  workshopId: string | null;
  contentRating: string;
  tags: string[];
  schemeColor: string | null;
  hasPreview: boolean;
  hasCustomCover: boolean;
  sceneEntryType: 'pkg' | 'loose' | null;
  sceneEntryFile: string | null;
  entryFile: string | null;
  hasProperties: boolean;
  favorite: boolean;
  hidden: boolean;
}

export interface WallpaperPropertyDef {
  key: string;
  type: string;
  text: string;
  value: unknown;
  order: number;
  condition?: string;
  min?: number;
  max?: number;
  step?: number;
  precision?: number;
  options?: Array<{ label: string; value: unknown }>;
}

export interface AppearanceSettings {
  homeEnabled: boolean;
  chatEnabled: boolean;
  homeOpacity: number;
  chatOpacity: number;
  homeBlur: number;
  chatBlur: number;
  homeScrim: number;
  chatScrim: number;
  focalX: number;
  focalY: number;
  glassAlpha: number;
  rendering: 'auto' | 'pixelated';
  mode: 'static' | 'animated';
  autoAccent: boolean;
  accentHex: string;
  animDurationSec: number;
  animStartSec: number;
  animFps: number;
  animWidth: number;
}

export interface RotationSettings {
  enabled: boolean;
  intervalMinutes: number;
  shuffle: boolean;
  playlist: string[];
  currentIndex: number;
  lastRotatedAt: number;
}

export interface ActiveWallpaperInfo {
  token: string | null;
  title: string;
  appliedAt: number;
  homeAsset: string | null;
  chatAsset: string | null;
  homeBytes?: number | null;
  chatBytes?: number | null;
  accentHex: string;
  mode: string;
}

export interface PluginSettings {
  customFolders: string[];
  favorites: string[];
  hidden: string[];
  propOverrides: Record<string, Record<string, unknown>>;
  customCovers: Record<string, string>;
  imports: Array<{ token: string; title: string; filePath: string; addedAt: number }>;
  appearance: AppearanceSettings;
  live?: Record<string, unknown>;
  ffmpegPath: string;
  rotation: RotationSettings;
  activeWallpaper: ActiveWallpaperInfo | null;
}

export interface DesktopMonitorMatch {
  monitor: string;
  token: string | null;
  matched: boolean;
  item: WallpaperItem | null;
}

export interface DesktopSyncInfo {
  source: 'wallpaper_engine' | 'windows_desktop' | 'none';
  weConfigFound: boolean;
  userKey: string | null;
  monitors: DesktopMonitorMatch[];
  hasWindowsFallback: boolean;
}

export interface FfmpegInfo {
  found: boolean;
  version: string | null;
  path: string | null;
  tried?: string[];
}

export interface StudioBootstrap {
  initialView?: 'library' | 'stage' | 'appearance' | 'rotation';
  initialQuery?: string;
  mediaOrigin: string;
  sessionToken: string;
  controlToken: string;
  libraryStats: {
    total: number;
    weConfigFound: boolean;
    workshopCount: number;
    installDirs: string[];
  };
  desktop: DesktopSyncInfo;
  settings: PluginSettings;
  ffmpeg: FfmpegInfo;
}

export interface CapturedFrame {
  source: 'webwallgl' | 'embedded-mp4' | 'video' | 'preview' | 'custom' | 'desktop-fallback';
  dataUrl: string;
  width: number;
  height: number;
  accentHex: string;
}

export type StudioTab = 'library' | 'stage' | 'appearance' | 'rotation';
