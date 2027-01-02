'use strict';

// Never run inside child iframes (e.g. scene-live, web wallpapers, MCP Apps)
if (window !== window.top) return;

function bootAgyWallpaperEngine() {
if (typeof window.__agyWeTeardown === 'function') {
  try { window.__agyWeTeardown(); } catch (_) {}
}

var API_BASE = __AGY_WE_BOOT__.apiBase;
var CONTROL_TOKEN = __AGY_WE_BOOT__.controlToken || '';
var VERSION = __AGY_WE_BOOT__.version;

var STATE = {
  mounted: true,
  version: VERSION,
  apiBase: API_BASE,
  live: null,
  activeItem: null,
  desktop: null,
  rotation: null,
  items: [],
  counts: {},
  propsSchema: {},
  propOverrides: {},
  webStorage: {},
  hasLiveFrame: false,
  sceneLiveFailures: {},
  softRetryCounts: {},
  onBatteryLow: false,
  drawerOpen: false,
  drawerTab: 'display',
  search: '',
  filterType: 'all',
  manualPaused: false,
  autoPaused: false,
  peek: false,
  mediaAspect: 16 / 9,
  stageKind: 'idle',
  stageStatus: '准备中…',
  stageFps: 0,
  sceneReady: false,
  pendingHiddenScene: false,
  loadSeq: 0,
  fallbackTimer: null,
  lastActiveToken: null,
};

window.__agyWeState = STATE;

var cleanups = [];
function addListener(target, ev, fn, opts) {
  target.addEventListener(ev, fn, opts);
  cleanups.push(function () {
    try { target.removeEventListener(ev, fn, opts); } catch (_) {}
  });
}

function apiFetch(path, opts) {
  var o = opts || {};
  var headers = Object.assign({ 'Content-Type': 'application/json' }, o.headers || {});
  if (CONTROL_TOKEN) headers['X-AGY-WE-Control'] = CONTROL_TOKEN;
  return fetch(API_BASE + '/api/' + path, Object.assign({}, o, { headers: headers })).then(function (r) {
    if (!r.ok) return r.text().then(function (t) { throw new Error('HTTP ' + r.status + ': ' + t); });
    return r.json();
  });
}

function effectiveFps() {
  var live = STATE.live || {};
  var base = Math.max(5, Math.min(120, Number(live.fps) || 30));
  if (live.batterySaver !== false && STATE.onBatteryLow) {
    return Math.min(base, 15);
  }
  return base;
}

function buildFormattedWebProperties() {
  var schema = STATE.propsSchema || {};
  var overrides = STATE.propOverrides || {};
  var out = {};
  var keys = Object.keys(schema);
  for (var i = 0; i < keys.length; i += 1) {
    var k = keys[i];
    out[k] = { value: overrides[k] !== undefined ? overrides[k] : schema[k].value };
  }
  var oKeys = Object.keys(overrides);
  for (var j = 0; j < oKeys.length; j += 1) {
    var ok = oKeys[j];
    if (out[ok] === undefined) out[ok] = { value: overrides[ok] };
  }
  return out;
}

function computeSceneFirstFrameTimeoutMs(item) {
  var bytes = item && typeof item.pkgBytes === 'number' ? item.pkgBytes : 0;
  var bonus = Math.round((bytes / (1.5 * 1024 * 1024)) * 1000);
  return Math.min(60000, Math.max(15000, 15000 + bonus));
}

function isLightHost() {
  return document.body.classList.contains('theme-light');
}

function isBrowserHoleActive() {
  var b = document.body;
  if (!b || typeof b.getAttribute !== 'function') return false;
  return b.getAttribute('data-has-browser-hole') === 'true'
    || b.getAttribute('data-has-drawer-browser-hole') === 'true';
}

function syncHostThemeAttr() {
  document.documentElement.setAttribute('data-agy-we-theme', isLightHost() ? 'light' : 'dark');
}

// --- 1. Host Surface Translucent Glass Stylesheet ---
var HOST_CSS = `
html[data-agy-we="on"] {
  --agy-we-surface-rgb: 14, 18, 28;
  --agy-we-card-rgb: 22, 27, 40;
  --agy-we-border-rgba: rgba(255, 255, 255, 0.12);
  --agy-we-fade-bg: #090c14;
  --agy-we-th-fg: #f8fafc;
}
html[data-agy-we="on"][data-agy-we-theme="light"] {
  --agy-we-surface-rgb: 255, 255, 255;
  --agy-we-card-rgb: 255, 255, 255;
  --agy-we-border-rgba: rgba(15, 23, 42, 0.12);
  --agy-we-fade-bg: #ffffff;
  --agy-we-th-fg: #0f172a;
}

html[data-agy-we="on"] {
  --body-background: transparent !important;
  background-color: var(--agy-we-fade-bg) !important;
  background-image: none !important;
}
html[data-agy-we="on"] body {
  --body-background: transparent !important;
  background-color: transparent !important;
  background-image: none !important;
}

html[data-agy-we="on"] #root {
  position: relative !important;
  z-index: 1 !important;
  background: transparent !important;
  transition: opacity 0.22s ease !important;
}

html[data-agy-we="on"][data-agy-we-peek="1"] #root {
  opacity: 0.03 !important;
  pointer-events: none !important;
}

html[data-agy-we="on"] .agy-shell,
html[data-agy-we="on"] .agy-inset-shell,
html[data-agy-we="on"] .agy-sheet,
html[data-agy-we="on"] [data-main-content-header],
html[data-agy-we="on"] [data-main-content-body],
html[data-agy-we="on"] [data-side-panel-body],
html[data-agy-we="on"] .bg-\\[var\\(--shell-canvas\\)\\],
html[data-agy-we="on"] [data-testid="window-controls-reserve"] {
  background: transparent !important;
  background-color: transparent !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
}

/* Clear white sidebar sub-elements (project headers, section headers, drop containers) */
html[data-agy-we="on"] [data-testid="sidebar-split"] .bg-sidebar,
html[data-agy-we="on"] [data-testid="sidebar-split"] [data-sidebar-section-drop-id],
html[data-agy-we="on"] [data-testid="sidebar-split"] [data-testid="project-header"],
html[data-agy-we="on"] [data-testid="sidebar-split"] [data-testid="project-header-container"],
html[data-agy-we="on"] [data-testid="sidebar-split"] [data-testid="section-header"],
html[data-agy-we="on"] [data-testid="sidebar-split"] [class*="section-header"] {
  background: transparent !important;
  background-color: transparent !important;
}

/* Scroll-gated frosted veil on sticky sidebar headers (prevents text bleed-through without altering virtualizer positioning) */
html[data-agy-we="on"][data-agy-we-sb-scrolled="1"] [data-testid="sidebar-split"] :is(
  [data-sidebar-section-drop-id][style*="sticky"],
  [data-sidebar-section-drop-id][class*="sticky"],
  [data-testid="section-header"][style*="sticky"],
  [data-testid="section-header"][class*="sticky"],
  [data-testid="pinned-section-header"],
  [class*="sticky"],
  [style*="sticky"]
) {
  background: linear-gradient(180deg, rgba(var(--agy-we-surface-rgb), 0.90) 74%, rgba(var(--agy-we-surface-rgb), 0.62) 92%, transparent) !important;
  backdrop-filter: blur(14px) saturate(120%) !important;
  -webkit-backdrop-filter: blur(14px) saturate(120%) !important;
  border-radius: 6px;
}

/* Left Sidebar: subtle unified tint without harsh border or separate blur box */
html[data-agy-we="on"] div.bg-sidebar[role="navigation"] {
  background-color: rgba(var(--agy-we-surface-rgb), var(--agy-we-sidebar-delta, 0.06)) !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
  border-right: none !important;
}

/* Selected sidebar conversation row */
html[data-agy-we="on"] [data-testid="conversation-row-sidebar"][data-selected="true"] {
  background-color: rgba(var(--agy-we-card-rgb), 0.42) !important;
}

/* Clear white horizontal fade gradient above composer */
html[data-agy-we="on"] [data-main-content-body] div.pointer-events-none[class*="bottom-0"] {
  background: transparent !important;
  background-image: none !important;
}

/* Clear top-of-conversation white fade gradients, scroll shadows, and inset seam pseudo-elements */
html[data-agy-we="on"] [data-main-content-header] {
  border-bottom: none !important;
  box-shadow: none !important;
}
html[data-agy-we="on"] [data-main-content-header]::before,
html[data-agy-we="on"] [data-main-content-header]::after,
html[data-agy-we="on"] [data-main-content-body]::before,
html[data-agy-we="on"] [data-main-content-body]::after,
html[data-agy-we="on"] [data-side-panel-body]::before,
html[data-agy-we="on"] [data-side-panel-body]::after,
html[data-agy-we="on"] [data-testid="conversation-view"]::before,
html[data-agy-we="on"] [data-testid="conversation-view"]::after {
  background: transparent !important;
  background-color: transparent !important;
  background-image: none !important;
  box-shadow: none !important;
  border: none !important;
}
html[data-agy-we="on"] [data-main-content-body] div.pointer-events-none[class*="top-0"]:not([data-testid="conversation-navigator"]):not(.inset-y-0):not(.bottom-0),
html[data-agy-we="on"] [data-testid="conversation-view"] div.pointer-events-none[class*="top-0"]:not([data-testid="conversation-navigator"]):not(.inset-y-0):not(.bottom-0),
html[data-agy-we="on"] [data-side-panel-body] div.pointer-events-none[class*="top-0"]:not([data-testid="conversation-navigator"]):not(.inset-y-0):not(.bottom-0),
html[data-agy-we="on"] [data-main-content-body] div.pointer-events-none[class*="bg-gradient-to-b"],
html[data-agy-we="on"] [data-testid="conversation-view"] div.pointer-events-none[class*="bg-gradient-to-b"],
html[data-agy-we="on"] [data-testid="autoscroll-viewport"] ~ div.pointer-events-none:not([data-testid="conversation-navigator"]):not(.inset-y-0) {
  background: transparent !important;
  background-color: transparent !important;
  background-image: none !important;
  box-shadow: none !important;
  opacity: 0 !important;
}

/* Interactive Floating Cards, Composer, Bubbles, Dialogs (iOS-style liquid glass) */
html[data-agy-we="on"] .surface-composer {
  background: transparent !important;
  border-color: var(--agy-we-border-rgba) !important;
}
html[data-agy-we="on"] .surface-composer-card,
html[data-agy-we="on"] [data-testid="user-message-bubble"],
html[data-agy-we="on"] [data-testid="new-conversation-button"],
html[data-agy-we="on"] [data-testid="changed-files-card"],
html[data-agy-we="on"] [role="dialog"] {
  background-color: rgba(var(--agy-we-card-rgb), var(--agy-we-card-alpha, 0.72)) !important;
  backdrop-filter: blur(var(--agy-we-glass-blur, 12px)) saturate(125%) !important;
  -webkit-backdrop-filter: blur(var(--agy-we-glass-blur, 12px)) saturate(125%) !important;
  border-color: var(--agy-we-border-rgba) !important;
}

/* Wallpaper Stage Container (opaque backing for backdrop-filter stability; opacity applies to media leaf) */
#agy-we-stage {
  position: fixed;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  overflow: hidden;
  opacity: 1;
  background-color: var(--agy-we-fade-bg, #090c14);
  -webkit-app-region: initial !important;
}
#agy-we-boot-poster {
  position: absolute;
  inset: 0;
  z-index: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: 50% var(--agy-we-focal-y, 50%);
  opacity: 0;
  pointer-events: none;
  display: block;
}
#agy-we-layers {
  position: absolute;
  inset: 0;
  z-index: 1;
  overflow: hidden;
}
.agy-we-layer {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: transparent;
}
.agy-we-layer--active {
  z-index: 1;
  opacity: 1;
}
.agy-we-layer--incoming {
  z-index: 2;
  opacity: 0;
  transition: opacity 0.36s ease;
}
.agy-we-layer--incoming.agy-we-layer--show {
  opacity: 1;
}
.agy-we-leaf {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  border: none;
  display: block;
  background: transparent;
  opacity: var(--agy-we-media-opacity, 1);
  filter: var(--agy-we-media-filter, none);
}
video.agy-we-leaf,
img.agy-we-leaf {
  object-fit: cover;
  object-position: 50% var(--agy-we-focal-y, 50%);
}
#agy-we-veil {
  position: absolute;
  inset: 0;
  z-index: 5;
  pointer-events: none;
  background-color: rgba(var(--agy-we-surface-rgb), var(--agy-we-veil-alpha, 0.34));
  transition: background-color 0.2s ease, opacity 0.22s ease;
}
html[data-agy-we="on"][data-agy-we-peek="1"] #agy-we-veil {
  opacity: 0 !important;
}

/* Text Clarity & Readability Enhancements */
html[data-agy-we="on"][data-agy-we-contrast="1"][data-agy-we-theme="light"] {
  --foreground: #09090b;
  --muted-foreground: #27272a;
  --color-muted-foreground: #27272a;
}
html[data-agy-we="on"][data-agy-we-contrast="1"][data-agy-we-theme="dark"] {
  --foreground: #f8fafc;
  --muted-foreground: #d4d4d8;
  --color-muted-foreground: #d4d4d8;
}
html[data-agy-we="on"][data-agy-we-clarity="halo"][data-agy-we-theme="light"] :is([data-testid="sidebar-split"], [data-main-content-header], [data-testid="conversation-view"]) {
  text-shadow: 0 0 6px rgba(255, 255, 255, 0.92), 0 1px 2px rgba(255, 255, 255, 0.85);
}
html[data-agy-we="on"][data-agy-we-clarity="strong"][data-agy-we-theme="light"] :is([data-testid="sidebar-split"], [data-main-content-header], [data-testid="conversation-view"]) {
  text-shadow: 0 0 10px rgba(255, 255, 255, 0.98), 0 0 4px rgba(255, 255, 255, 0.98), 0 1px 1px rgba(255, 255, 255, 0.95);
}
html[data-agy-we="on"][data-agy-we-clarity="halo"][data-agy-we-theme="dark"] :is([data-testid="sidebar-split"], [data-main-content-header], [data-testid="conversation-view"]) {
  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.88), 0 0 8px rgba(0, 0, 0, 0.6);
}
html[data-agy-we="on"][data-agy-we-clarity="strong"][data-agy-we-theme="dark"] :is([data-testid="sidebar-split"], [data-main-content-header], [data-testid="conversation-view"]) {
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.98), 0 0 10px rgba(0, 0, 0, 0.88), 0 0 4px rgba(0, 0, 0, 0.9);
}
html[data-agy-we="on"][data-agy-we-clarity="stroke"][data-agy-we-theme="light"] :is([data-testid="sidebar-split"], [data-main-content-header], [data-testid="conversation-view"]) {
  paint-order: stroke fill;
  -webkit-text-stroke: 2.4px rgba(255, 255, 255, 0.92);
  text-shadow: 0 1px 2px rgba(255, 255, 255, 0.75), 0 0 5px rgba(255, 255, 255, 0.55);
}
html[data-agy-we="on"][data-agy-we-clarity="stroke"][data-agy-we-theme="dark"] :is([data-testid="sidebar-split"], [data-main-content-header], [data-testid="conversation-view"]) {
  paint-order: stroke fill;
  -webkit-text-stroke: 2.6px rgba(9, 12, 20, 0.92);
  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.88), 0 0 5px rgba(0, 0, 0, 0.60);
}
html[data-agy-we="on"][data-agy-we-clarity] :is(pre, pre *, code, kbd, input, textarea, [contenteditable], .surface-composer-card, .surface-composer-card *, svg, svg *) {
  text-shadow: none !important;
  -webkit-text-stroke: 0 transparent !important;
  paint-order: normal !important;
}
html[data-agy-we="on"][data-agy-we-resp-glass="1"] [data-testid="agent-response"] {
  background-color: rgba(var(--agy-we-card-rgb), var(--agy-we-resp-alpha, 0.58)) !important;
  backdrop-filter: blur(10px) saturate(120%) !important;
  -webkit-backdrop-filter: blur(10px) saturate(120%) !important;
  border: 1px solid var(--agy-we-border-rgba) !important;
  border-radius: 14px !important;
  padding: 12px 16px !important;
}
html[data-agy-we="on"][data-agy-we-resp-glass="1"] [data-testid="agent-response"] pre {
  background-color: rgba(var(--agy-we-card-rgb), 0.72) !important;
}

/* Markdown tables: translucent glass frame & crisp high-contrast header (overrides opaque thead and light halo wash-out) */
html[data-agy-we="on"][data-agy-we="on"][data-agy-we="on"] :is([data-markdown-root], [data-testid="agent-response"], [data-testid="planner-response-text"], [data-testid="artifact-view"]) :is(.agy-md-table.md-table-frame, .md-table-host > .md-table-scroll) {
  background: rgba(var(--agy-we-card-rgb), 0.34) !important;
  border-color: var(--agy-we-border-rgba) !important;
  box-shadow: none !important;
}
html[data-agy-we="on"][data-agy-we="on"][data-agy-we="on"] :is([data-markdown-root], [data-testid="agent-response"], [data-testid="planner-response-text"], [data-testid="artifact-view"]) table thead,
html[data-agy-we="on"][data-agy-we="on"][data-agy-we="on"] :is([data-markdown-root], [data-testid="agent-response"], [data-testid="planner-response-text"], [data-testid="artifact-view"]) table thead tr {
  background: transparent !important;
  background-color: transparent !important;
  background-image: none !important;
}
html[data-agy-we="on"][data-agy-we="on"][data-agy-we="on"] :is([data-markdown-root], [data-testid="agent-response"], [data-testid="planner-response-text"], [data-testid="artifact-view"]) table thead th {
  background: rgba(var(--agy-we-card-rgb), 0.50) !important;
  background-color: rgba(var(--agy-we-card-rgb), 0.50) !important;
  background-image: none !important;
  color: var(--agy-we-th-fg, var(--foreground)) !important;
  opacity: 1 !important;
  text-shadow: none !important;
  -webkit-text-stroke: 0 transparent !important;
  paint-order: normal !important;
  border-bottom: 1px solid var(--agy-we-border-rgba) !important;
}
html[data-agy-we="on"][data-agy-we="on"][data-agy-we="on"] :is([data-markdown-root], [data-testid="agent-response"], [data-testid="planner-response-text"], [data-testid="artifact-view"]) table thead th * {
  color: inherit !important;
  opacity: 1 !important;
  text-shadow: none !important;
  -webkit-text-stroke: 0 transparent !important;
  paint-order: normal !important;
}

/* Inline code pills: deeper high-contrast ink without thickening glyphs */
html[data-agy-we="on"][data-agy-we="on"][data-agy-we="on"][data-agy-we-theme="light"] :is([data-testid="conversation-view"], [data-markdown-root], [data-testid="agent-response"], [data-testid="planner-response-text"], [data-testid="artifact-view"]) :not(pre) > code {
  color: #020617 !important;
  opacity: 1 !important;
}
html[data-agy-we="on"][data-agy-we="on"][data-agy-we="on"][data-agy-we-theme="dark"] :is([data-testid="conversation-view"], [data-markdown-root], [data-testid="agent-response"], [data-testid="planner-response-text"], [data-testid="artifact-view"]) :not(pre) > code {
  color: #ffffff !important;
  opacity: 1 !important;
}
html[data-agy-we="on"][data-agy-we="on"][data-agy-we-clarity="stroke"][data-agy-we-theme="light"] :is([data-testid="conversation-view"], [data-markdown-root], [data-testid="agent-response"], [data-testid="planner-response-text"], [data-testid="artifact-view"]) :not(pre) > code {
  text-shadow: 0 0 3px rgba(255, 255, 255, 0.72) !important;
}
html[data-agy-we="on"][data-agy-we="on"][data-agy-we-clarity="stroke"][data-agy-we-theme="dark"] :is([data-testid="conversation-view"], [data-markdown-root], [data-testid="agent-response"], [data-testid="planner-response-text"], [data-testid="artifact-view"]) :not(pre) > code {
  text-shadow: 0 0 4px rgba(0, 0, 0, 0.80) !important;
}
html[data-agy-we="on"][data-agy-we="on"][data-agy-we="on"] .surface-composer-card :is(code, code *) {
  -webkit-text-stroke: 0 transparent !important;
  paint-order: normal !important;
  text-shadow: none !important;
}

/* Built-in Browser Hole Avoidance: yield immediately so native Electron WebContentsView shows through */
html[data-agy-we-hole="1"] {
  --body-background: transparent !important;
  background: transparent !important;
  background-color: transparent !important;
  background-image: none !important;
}
html[data-agy-we-hole="1"] #agy-we-stage,
body[data-has-browser-hole="true"] #agy-we-stage,
body[data-has-drawer-browser-hole="true"] #agy-we-stage {
  display: none !important;
  visibility: hidden !important;
  opacity: 0 !important;
}
`;

var styleEl = document.createElement('style');
styleEl.id = 'agy-we-style';
styleEl.textContent = HOST_CSS;
document.head.appendChild(styleEl);

// --- 2. Wallpaper Stage DOM (dual-layer zero-flicker architecture) ---
var stageEl = document.createElement('div');
stageEl.id = 'agy-we-stage';
stageEl.setAttribute('aria-hidden', 'true');

var bootPosterEl = document.createElement('img');
bootPosterEl.id = 'agy-we-boot-poster';
bootPosterEl.alt = '';

var layersEl = document.createElement('div');
layersEl.id = 'agy-we-layers';

var veilEl = document.createElement('div');
veilEl.id = 'agy-we-veil';

stageEl.appendChild(bootPosterEl);
stageEl.appendChild(layersEl);
stageEl.appendChild(veilEl);
document.body.insertBefore(stageEl, document.body.firstChild);

var currentLayer = null;
var pendingLayer = null;
var retiringLayers = [];
var bootPosterTimer = null;

function clearBootPosterTimer() {
  if (bootPosterTimer) { clearTimeout(bootPosterTimer); bootPosterTimer = null; }
}

function hideBootPoster() {
  clearBootPosterTimer();
  bootPosterEl.style.opacity = '0';
  bootPosterEl.removeAttribute('src');
}

function postToLayer(layer, payload) {
  if (!layer || !layer.iframe) return;
  try {
    layer.iframe.contentWindow && layer.iframe.contentWindow.postMessage(payload, '*');
  } catch (_) {}
}

function postToScene(payload) {
  if (currentLayer && currentLayer.kind === 'scene' && currentLayer.iframe) postToLayer(currentLayer, payload);
  if (pendingLayer && pendingLayer.kind === 'scene' && pendingLayer.iframe) postToLayer(pendingLayer, payload);
}

function postToWeb(payload) {
  if (currentLayer && currentLayer.kind === 'web' && currentLayer.iframe) postToLayer(currentLayer, payload);
  if (pendingLayer && pendingLayer.kind === 'web' && pendingLayer.iframe) postToLayer(pendingLayer, payload);
}

function destroyLayer(layer) {
  if (!layer || layer.destroyed) return;
  layer.destroyed = true;
  if (layer.timer) { clearTimeout(layer.timer); layer.timer = null; }
  if (layer.commitTimer) { clearTimeout(layer.commitTimer); layer.commitTimer = null; }
  if (Array.isArray(layer.cleanups)) {
    for (var i = 0; i < layer.cleanups.length; i += 1) {
      try { layer.cleanups[i](); } catch (_) {}
    }
    layer.cleanups.length = 0;
  }
  if (layer.iframe) {
    try {
      if (layer.kind === 'scene') postToLayer(layer, { type: 'we:destroy' });
      layer.iframe.src = 'about:blank';
    } catch (_) {}
  }
  if (layer.mediaEl && layer.mediaEl.tagName === 'VIDEO') {
    try {
      layer.mediaEl.pause();
      layer.mediaEl.removeAttribute('src');
      layer.mediaEl.load();
    } catch (_) {}
  }
  try { layer.el && layer.el.remove(); } catch (_) {}
}

function flushRetiringLayers() {
  while (retiringLayers.length > 0) {
    destroyLayer(retiringLayers.shift());
  }
}

function clearAllLayers() {
  clearBootPosterTimer();
  hideBootPoster();
  if (pendingLayer) { destroyLayer(pendingLayer); pendingLayer = null; }
  if (currentLayer) { destroyLayer(currentLayer); currentLayer = null; }
  flushRetiringLayers();
  STATE.sceneReady = false;
}

function updateMediaGeometry() {
  var live = STATE.live;
  if (!live) return;
  var focalY = Math.round(Math.max(0, Math.min(1, live.focalY !== undefined ? live.focalY : 0.5)) * 100);
  document.documentElement.style.setProperty('--agy-we-focal-y', focalY + '%');
  if (currentLayer && currentLayer.kind === 'scene') {
    postToLayer(currentLayer, { type: 'we:set-fit', fit: 'cover' });
  }
}

function applyLiveVisualVars() {
  var live = STATE.live;
  if (!live) return;
  var rootEl = document.documentElement;
  var hole = isBrowserHoleActive();
  if (hole) rootEl.setAttribute('data-agy-we-hole', '1');
  else rootEl.removeAttribute('data-agy-we-hole');
  var on = Boolean(live.enabled && STATE.activeItem && !hole);
  if (on) {
    rootEl.setAttribute('data-agy-we', 'on');
    stageEl.style.display = 'block';
  } else {
    rootEl.removeAttribute('data-agy-we');
    stageEl.style.display = 'none';
    if (!live.enabled && (currentLayer || pendingLayer)) {
      clearAllLayers();
      STATE.lastActiveToken = null;
      STATE.stageKind = 'idle';
      STATE.stageStatus = '壁纸已关闭（已释放渲染资源）';
      renderDrawerStatus();
    }
  }
  syncHostThemeAttr();

  var clarity = live.textClarity === 'off' || live.textClarity === 'strong' || live.textClarity === 'stroke' ? live.textClarity : 'halo';
  if (clarity === 'off') rootEl.removeAttribute('data-agy-we-clarity');
  else rootEl.setAttribute('data-agy-we-clarity', clarity);

  var respGlass = live.responseGlass !== false;
  if (respGlass) rootEl.setAttribute('data-agy-we-resp-glass', '1');
  else rootEl.removeAttribute('data-agy-we-resp-glass');

  var contrast = live.textContrast !== false;
  if (contrast) rootEl.setAttribute('data-agy-we-contrast', '1');
  else rootEl.removeAttribute('data-agy-we-contrast');

  var rootStyle = rootEl.style;
  rootStyle.setProperty('--agy-we-veil-alpha', String(live.veilAlpha !== undefined ? live.veilAlpha : 0.34));
  rootStyle.setProperty('--agy-we-sidebar-delta', String(live.sidebarDelta !== undefined ? live.sidebarDelta : 0.06));
  rootStyle.setProperty('--agy-we-card-alpha', String(live.cardAlpha !== undefined ? live.cardAlpha : 0.72));
  rootStyle.setProperty('--agy-we-glass-blur', Math.round(live.glassBlur !== undefined ? live.glassBlur : 12) + 'px');
  rootStyle.setProperty('--agy-we-resp-alpha', String(live.responseGlassAlpha !== undefined ? live.responseGlassAlpha : 0.58));

  // Opacity & filter live on media leaves so #agy-we-stage remains an opaque compositor backing
  // and default filter is literally "none" (preserves Chromium hardware video overlay clarity).
  var mediaOpacity = live.opacity !== undefined ? live.opacity : 1;
  rootStyle.setProperty('--agy-we-media-opacity', String(mediaOpacity));
  var filters = [];
  if (live.brightness !== undefined && live.brightness !== 1) filters.push('brightness(' + live.brightness + ')');
  if (live.wallpaperBlur > 0) filters.push('blur(' + live.wallpaperBlur + 'px)');
  rootStyle.setProperty('--agy-we-media-filter', filters.length ? filters.join(' ') : 'none');

  updateMediaGeometry();
}

function effectivePaused() {
  return Boolean(STATE.manualPaused || STATE.autoPaused);
}

function syncPlaybackPause() {
  var p = effectivePaused();
  if (currentLayer) {
    if (currentLayer.kind === 'scene' || currentLayer.kind === 'web') {
      postToLayer(currentLayer, { type: 'we:pause', paused: p });
    } else if (currentLayer.mediaEl && currentLayer.mediaEl.tagName === 'VIDEO') {
      if (p) currentLayer.mediaEl.pause();
      else currentLayer.mediaEl.play().catch(function () {});
    }
  }
  renderFloatingPill();
}

function commitPendingLayer(layer) {
  if (!layer || layer.destroyed || layer.revealed) return;
  if (pendingLayer !== layer) return;
  layer.revealed = true;
  if (layer.timer) { clearTimeout(layer.timer); layer.timer = null; }
  pendingLayer = null;

  var outgoing = currentLayer;
  currentLayer = layer;
  STATE.stageKind = layer.kind;
  STATE.stageStatus = layer.statusText || STATE.stageStatus;
  STATE.sceneReady = layer.kind === 'scene';
  if (layer.kind === 'scene') {
    layer.lastStatsAt = Date.now();
    layer.zeroFpsTicks = 0;
    layer.stallHealed = false;
  }

  if (effectivePaused()) {
    if (layer.kind === 'scene' || layer.kind === 'web') {
      postToLayer(layer, { type: 'we:pause', paused: true });
    } else if (layer.mediaEl && layer.mediaEl.tagName === 'VIDEO') {
      layer.mediaEl.pause();
    }
  }

  // Keep at most 2 layers alive (outgoing + incoming) to protect GPU memory
  flushRetiringLayers();

  if (!outgoing) {
    layer.el.className = 'agy-we-layer agy-we-layer--active';
    clearBootPosterTimer();
    bootPosterTimer = setTimeout(hideBootPoster, 360);
    renderDrawerStatus();
    return;
  }

  outgoing.el.className = 'agy-we-layer agy-we-layer--active';
  retiringLayers.push(outgoing);
  void layer.el.offsetWidth;
  layer.el.classList.add('agy-we-layer--show');

  layer.commitTimer = setTimeout(function () {
    layer.commitTimer = null;
    var idx = retiringLayers.indexOf(outgoing);
    if (idx >= 0) retiringLayers.splice(idx, 1);
    destroyLayer(outgoing);
    if (currentLayer === layer && !layer.destroyed) {
      layer.el.className = 'agy-we-layer agy-we-layer--active';
    }
    hideBootPoster();
  }, 420);

  renderDrawerStatus();
}

function createIncomingLayer(item, seq, kind, statusText) {
  var wrap = document.createElement('div');
  wrap.className = 'agy-we-layer agy-we-layer--incoming';
  layersEl.appendChild(wrap);
  return {
    seq: seq,
    item: item,
    kind: kind,
    statusText: statusText || '',
    el: wrap,
    mediaEl: null,
    iframe: null,
    timer: null,
    commitTimer: null,
    cleanups: [],
    revealed: false,
    destroyed: false,
    fallbackStarted: false,
    lastStatsAt: 0,
    zeroFpsTicks: 0,
    stallHealed: false,
  };
}

function isPerSceneGpuFailure(reason) {
  var r = String(reason || '');
  if (!r || /WEBGL2_UNAVAILABLE/i.test(r)) return false;
  return /上下文丢失|ContextLost|着色器|Luminance gate/i.test(r);
}

function recordSceneFailure(token, reason) {
  if (!token || !isPerSceneGpuFailure(reason)) return;
  STATE.sceneLiveFailures = Object.assign({}, STATE.sceneLiveFailures || {});
  STATE.sceneLiveFailures[token] = { reason: String(reason).slice(0, 200), at: Date.now() };
  apiFetch('scene-failure', {
    method: 'POST',
    body: JSON.stringify({ token: token, reason: String(reason).slice(0, 200) }),
  }).catch(function () {});
}

function clearSceneFailure(token, retryMount) {
  if (!token) return;
  if (STATE.sceneLiveFailures) {
    var next = Object.assign({}, STATE.sceneLiveFailures);
    delete next[token];
    STATE.sceneLiveFailures = next;
  }
  apiFetch('scene-failure', {
    method: 'POST',
    body: JSON.stringify({ token: token, clear: true }),
  }).then(function (r) {
    if (r && r.sceneLiveFailures) STATE.sceneLiveFailures = r.sceneLiveFailures;
    if (retryMount && STATE.activeItem && STATE.activeItem.token === token) {
      mountWallpaper(STATE.activeItem, true);
    }
    if (STATE.drawerOpen && STATE.drawerTab === 'scene') renderDrawer();
  }).catch(function () {});
}

function mountImageFallbackLayer(item, seq, url, statusText) {
  if (seq !== STATE.loadSeq) return;
  if (pendingLayer) { destroyLayer(pendingLayer); pendingLayer = null; }
  var layer = createIncomingLayer(item, seq, 'scene-tex-fallback', statusText);
  pendingLayer = layer;
  var img = document.createElement('img');
  img.className = 'agy-we-leaf';
  img.alt = '';
  img.onload = function () {
    if (layer.destroyed || layer.seq !== STATE.loadSeq) return;
    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
      STATE.mediaAspect = img.naturalWidth / img.naturalHeight;
      layer.statusText = statusText + ' (' + img.naturalWidth + '×' + img.naturalHeight + ')';
    }
    var commit = function () { commitPendingLayer(layer); };
    if (typeof img.decode === 'function') img.decode().then(commit, commit);
    else commit();
  };
  img.onerror = function () {
    if (layer.destroyed || layer.seq !== STATE.loadSeq) return;
    mountPreviewFallbackLayer(item, seq, '内嵌原图解码失败');
  };
  img.src = url;
  layer.mediaEl = img;
  layer.el.appendChild(img);
  layer.timer = setTimeout(function () {
    if (!layer.destroyed && layer.seq === STATE.loadSeq && !layer.revealed) commitPendingLayer(layer);
  }, 6000);
}

function triggerFallbackChain(layer, reason) {
  if (!layer || layer.destroyed || layer.seq !== STATE.loadSeq || layer.fallbackStarted) return;
  layer.fallbackStarted = true;
  if (layer.timer) { clearTimeout(layer.timer); layer.timer = null; }
  var item = layer.item;
  var seq = layer.seq;
  var isWebglBlocked = /WEBGL2_UNAVAILABLE/i.test(String(reason || ''));
  var isHardGpu = isPerSceneGpuFailure(reason);

  // Soft transient failures: retry once before falling back (never recorded to persistent sceneLiveFailures)
  if (item && item.type === 'scene' && !isHardGpu && !isWebglBlocked) {
    var retries = STATE.softRetryCounts[item.token] || 0;
    if (retries < 1) {
      STATE.softRetryCounts[item.token] = retries + 1;
      STATE.stageStatus = '瞬时加载异常，正在自动重试一次…';
      renderDrawerStatus();
      mountWallpaper(item, true);
      return;
    }
  }

  if (item && item.type === 'scene' && isHardGpu) recordSceneFailure(item.token, reason);
  STATE.stageStatus = '实时场景回退中：' + reason;
  renderDrawerStatus();

  if (item.type === 'scene') {
    apiFetch('fallback-mp4', {
      method: 'POST',
      body: JSON.stringify({ token: item.token }),
    }).then(function (fb) {
      if (seq !== STATE.loadSeq) return;
      if (fb && fb.found && fb.url) {
        if (fb.kind === 'image') {
          var label = fb.source === 'gpu-frame' ? '场景实时抓帧缓存' : '场景高清原图';
          var hint = isWebglBlocked
            ? label + '（当前会话 WebGL2 已被 GPU 保护暂停，重启可恢复动态）'
            : label;
          mountImageFallbackLayer(item, seq, fb.url, hint);
        } else {
          mountVideoLayer(item, seq, fb.url, 'embedded-mp4', '内嵌视频降级 (' + (fb.entryName || 'mp4') + ')');
        }
      } else {
        mountPreviewFallbackLayer(item, seq, reason);
      }
    }).catch(function () {
      if (seq !== STATE.loadSeq) return;
      mountPreviewFallbackLayer(item, seq, reason);
    });
  } else {
    mountPreviewFallbackLayer(item, seq, reason);
  }
}

function mountPreviewFallbackLayer(item, seq, reason) {
  if (seq !== STATE.loadSeq) return;
  if (pendingLayer) { destroyLayer(pendingLayer); pendingLayer = null; }
  var layer = createIncomingLayer(item, seq, 'preview', item.hasPreview ? ('预览图降级：' + reason) : ('渲染失败且无预览图：' + reason));
  pendingLayer = layer;
  if (item.hasPreview) {
    var img = document.createElement('img');
    img.className = 'agy-we-leaf';
    img.alt = '';
    img.onload = function () {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) STATE.mediaAspect = img.naturalWidth / img.naturalHeight;
      commitPendingLayer(layer);
    };
    img.onerror = function () { commitPendingLayer(layer); };
    img.src = API_BASE + '/preview/' + encodeURIComponent(item.token);
    layer.mediaEl = img;
    layer.el.appendChild(img);
    layer.timer = setTimeout(function () { commitPendingLayer(layer); }, 3000);
  } else {
    commitPendingLayer(layer);
  }
}

function mountVideoLayer(item, seq, url, kind, statusText) {
  if (seq !== STATE.loadSeq) return;
  if (pendingLayer) { destroyLayer(pendingLayer); pendingLayer = null; }
  var layer = createIncomingLayer(item, seq, kind, statusText);
  pendingLayer = layer;

  var v = document.createElement('video');
  v.className = 'agy-we-leaf';
  v.crossOrigin = 'anonymous';
  v.preload = 'auto';
  v.autoplay = true;
  v.loop = true;
  v.muted = (STATE.live && STATE.live.volume > 0) ? false : true;
  v.volume = (STATE.live && STATE.live.volume) || 0;
  v.playsInline = true;
  // Do NOT assign preview.jpg / preview.gif as poster — avoid low-res preview flash before true decoded frame.
  var onMeta = function () {
    if (v.videoWidth > 0 && v.videoHeight > 0) {
      STATE.mediaAspect = v.videoWidth / v.videoHeight;
      updateMediaGeometry();
    }
  };
  var onFrameReady = function () {
    if (layer.destroyed || layer.seq !== STATE.loadSeq) return;
    if (v.readyState >= 2) {
      if (v.videoWidth > 0 && v.videoHeight > 0) {
        STATE.mediaAspect = v.videoWidth / v.videoHeight;
        layer.statusText = statusText + ' (' + v.videoWidth + '×' + v.videoHeight + ')';
      }
      commitPendingLayer(layer);
    }
  };
  var onErr = function () {
    if (layer.destroyed || layer.seq !== STATE.loadSeq) return;
    mountPreviewFallbackLayer(item, seq, '视频解码失败');
  };
  v.addEventListener('loadedmetadata', onMeta);
  v.addEventListener('loadeddata', onFrameReady);
  v.addEventListener('canplay', onFrameReady);
  v.addEventListener('playing', onFrameReady);
  v.addEventListener('error', onErr);
  layer.cleanups.push(function () {
    v.removeEventListener('loadedmetadata', onMeta);
    v.removeEventListener('loadeddata', onFrameReady);
    v.removeEventListener('canplay', onFrameReady);
    v.removeEventListener('playing', onFrameReady);
    v.removeEventListener('error', onErr);
  });

  v.src = url;
  layer.mediaEl = v;
  layer.el.appendChild(v);
  if (!effectivePaused()) v.play().catch(function () {});
  STATE.stageStatus = '正在加载高清视频帧…';
  renderDrawerStatus();

  layer.timer = setTimeout(function () {
    if (!layer.destroyed && layer.seq === STATE.loadSeq && !layer.revealed) {
      commitPendingLayer(layer);
    }
  }, 8000);
}

function mountWallpaper(item, forceReload) {
  if (!item || !(STATE.live && STATE.live.enabled)) {
    clearAllLayers();
    STATE.lastActiveToken = null;
    STATE.stageKind = 'idle';
    STATE.stageStatus = item ? '壁纸已关闭（已释放渲染资源）' : '未选择壁纸';
    applyLiveVisualVars();
    renderDrawerStatus();
    return;
  }

  if (!forceReload && STATE.lastActiveToken === item.token && (currentLayer || pendingLayer)) {
    applyLiveVisualVars();
    return;
  }

  STATE.lastActiveToken = item.token;
  var seq = ++STATE.loadSeq;
  if (pendingLayer) { destroyLayer(pendingLayer); pendingLayer = null; }
  STATE.stageFps = 0;
  STATE.mediaAspect = 16 / 9;

  // Cold start only: show preview underneath until the first real layer arrives (never on switches)
  if (!currentLayer && item.hasPreview && item.type !== 'video') {
    bootPosterEl.src = API_BASE + '/preview/' + encodeURIComponent(item.token);
    bootPosterEl.style.opacity = '1';
  }

  var live = STATE.live || {};
  applyLiveVisualVars();

  if (item.type === 'video') {
    mountVideoLayer(item, seq, API_BASE + '/media/' + encodeURIComponent(item.token), 'video', '硬件解码视频播放中');
    return;
  }

  if (item.type === 'picture') {
    var imgLayer = createIncomingLayer(item, seq, 'picture', '高清原图显示中');
    pendingLayer = imgLayer;
    var img = document.createElement('img');
    img.className = 'agy-we-leaf';
    img.crossOrigin = 'anonymous';
    img.onload = function () {
      if (imgLayer.destroyed || imgLayer.seq !== STATE.loadSeq) return;
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        STATE.mediaAspect = img.naturalWidth / img.naturalHeight;
        imgLayer.statusText = '高清原图 (' + img.naturalWidth + '×' + img.naturalHeight + ')';
      }
      var commit = function () { commitPendingLayer(imgLayer); };
      if (typeof img.decode === 'function') img.decode().then(commit, commit);
      else commit();
    };
    img.onerror = function () { commitPendingLayer(imgLayer); };
    img.src = API_BASE + '/media/' + encodeURIComponent(item.token);
    imgLayer.mediaEl = img;
    imgLayer.el.appendChild(img);
    imgLayer.timer = setTimeout(function () { commitPendingLayer(imgLayer); }, 6000);
    STATE.stageStatus = '正在解码高清原图…';
    renderDrawerStatus();
    return;
  }

  if (item.type === 'web') {
    var webLayer = createIncomingLayer(item, seq, 'web', 'Web 壁纸沙箱运行中');
    pendingLayer = webLayer;
    var entry = item.entryFile || 'index.html';
    var wf = document.createElement('iframe');
    wf.className = 'agy-we-leaf';
    wf.setAttribute('sandbox', 'allow-scripts');
    wf.setAttribute('scrolling', 'no');
    wf.onload = function () { commitPendingLayer(webLayer); };
    wf.src = API_BASE + '/web-files/' + encodeURIComponent(item.token) + '/' + encodeURI(entry);
    webLayer.iframe = wf;
    webLayer.mediaEl = wf;
    webLayer.el.appendChild(wf);
    webLayer.timer = setTimeout(function () { commitPendingLayer(webLayer); }, 8000);
    STATE.stageStatus = '正在加载 Web 壁纸…';
    renderDrawerStatus();
    return;
  }

  // Scene -> check per-scene crash memory before spawning a WebWallGL iframe
  var knownFailure = STATE.sceneLiveFailures && STATE.sceneLiveFailures[item.token];
  if (knownFailure && item.sceneEntryType === 'pkg') {
    var skipLayer = createIncomingLayer(item, seq, 'scene', '已跳过曾触发崩溃的动态场景');
    pendingLayer = skipLayer;
    triggerFallbackChain(skipLayer, knownFailure.reason || '已记录 GPU 崩溃');
    return;
  }

  // Scene -> fresh isolated WebWallGL iframe (no GL context reuse across different scenes)
  if (document.hidden) {
    STATE.pendingHiddenScene = true;
    STATE.stageKind = 'scene';
    STATE.stageStatus = '窗口最小化/隐藏中，切回后自动启动 WebWallGL 实时渲染';
    renderDrawerStatus();
    return;
  }
  STATE.pendingHiddenScene = false;

  var sceneLayer = createIncomingLayer(item, seq, 'scene', 'WebWallGL 实时渲染');
  pendingLayer = sceneLayer;

  var isNative = (live.renderQuality || 'native') === 'native';
  var q = new URLSearchParams({
    token: item.token,
    fit: 'cover',
    fps: String(effectiveFps()),
    volume: String(live.volume || 0),
    scriptTrust: live.scriptTrust || 'trusted',
    renderDpr: isNative ? '0' : '1',
    autoq: isNative ? '0' : '1',
  });
  if (isNative) {
    q.set('resources', 'native');
    q.set('vidscale', '1');
  }
  if (live.antiAliasing === 'fxaa') {
    q.set('aa', 'fxaa');
  }
  var overrides = STATE.propOverrides && Object.keys(STATE.propOverrides).length ? STATE.propOverrides : {};
  if (Object.keys(overrides).length) {
    try { q.set('props', JSON.stringify(overrides)); } catch (_) {}
  }

  var sf = document.createElement('iframe');
  sf.className = 'agy-we-leaf agy-we-scene-frame';
  sf.setAttribute('scrolling', 'no');
  sf.setAttribute('allow', 'autoplay');
  sf.src = API_BASE + '/scene-live/index.html?' + q.toString();
  sceneLayer.iframe = sf;
  sceneLayer.mediaEl = sf;
  sceneLayer.el.appendChild(sf);
  var firstFrameBudget = computeSceneFirstFrameTimeoutMs(item);
  STATE.stageStatus = '正在装载 WebWallGL 场景 (超时预算 ' + Math.round(firstFrameBudget / 1000) + 's)…';
  renderDrawerStatus();

  sceneLayer.timer = setTimeout(function () {
    if (!sceneLayer.destroyed && sceneLayer.seq === STATE.loadSeq && !sceneLayer.revealed && !document.hidden) {
      triggerFallbackChain(sceneLayer, 'WebWallGL 首帧超时');
    }
  }, firstFrameBudget);
}

// Listen to messages from scene-live & web wallpaper iframes, matched strictly by ev.source
addListener(window, 'message', function (ev) {
  var d = ev && ev.data;
  if (!d || typeof d !== 'object') return;
  if (!d.__agyWeScene && !d.__agyWeWeb) return;
  var layer = null;
  if (pendingLayer && pendingLayer.iframe && ev.source === pendingLayer.iframe.contentWindow) layer = pendingLayer;
  else if (currentLayer && currentLayer.iframe && ev.source === currentLayer.iframe.contentWindow) layer = currentLayer;
  if (!layer || layer.destroyed) return;

  if (d.__agyWeWeb) {
    var tok = layer.item && layer.item.token;
    if (d.type === 'we:ready') {
      postToLayer(layer, { type: 'we:storage:init', data: STATE.webStorage || {} });
      postToLayer(layer, { type: 'we:properties', properties: buildFormattedWebProperties() });
      postToLayer(layer, { type: 'we:general', settings: { fps: effectiveFps(), volume: (STATE.live && STATE.live.volume) || 0 } });
      postToLayer(layer, { type: 'we:pause', paused: effectivePaused() });
    } else if (tok && d.type === 'we:storage:set' && typeof d.key === 'string') {
      STATE.webStorage = Object.assign({}, STATE.webStorage || {});
      STATE.webStorage[d.key] = String(d.value !== undefined ? d.value : '');
      apiFetch('web-storage/' + encodeURIComponent(tok), {
        method: 'POST',
        body: JSON.stringify({ op: 'set', key: d.key, value: STATE.webStorage[d.key] }),
      }).catch(function () {});
    } else if (tok && d.type === 'we:storage:remove' && typeof d.key === 'string') {
      var nextWs = Object.assign({}, STATE.webStorage || {});
      delete nextWs[d.key];
      STATE.webStorage = nextWs;
      apiFetch('web-storage/' + encodeURIComponent(tok), {
        method: 'POST',
        body: JSON.stringify({ op: 'remove', key: d.key }),
      }).catch(function () {});
    } else if (tok && d.type === 'we:storage:clear') {
      STATE.webStorage = {};
      apiFetch('web-storage/' + encodeURIComponent(tok), {
        method: 'POST',
        body: JSON.stringify({ op: 'clear' }),
      }).catch(function () {});
    }
    return;
  }

  if (d.type === 'we:ready') {
    if (d.width > 0 && d.height > 0) STATE.mediaAspect = d.width / d.height;
    layer.statusText = 'WebWallGL 实时渲染 (' + (d.width || '?') + '×' + (d.height || '?') + ')';
    layer.lastStatsAt = Date.now();
    layer.zeroFpsTicks = 0;
    if (layer.item) delete STATE.softRetryCounts[layer.item.token];
    if (pendingLayer === layer) commitPendingLayer(layer);
    else if (currentLayer === layer) {
      STATE.sceneReady = true;
      STATE.stageStatus = layer.statusText;
      renderDrawerStatus();
    }
    if (STATE.propOverrides && Object.keys(STATE.propOverrides).length) {
      postToLayer(layer, { type: 'we:props', properties: STATE.propOverrides });
    }
    // Auto GPU frame backfill after first frame passes luminance gate
    if (STATE.live && STATE.live.autoCaptureCover !== false && !STATE.hasLiveFrame && layer.item) {
      postToLayer(layer, { type: 'we:capture', maxDim: 1280, auto: true });
    }
  } else if (d.type === 'we:captured' && d.dataUrl && layer.item) {
    var capTok = layer.item.token;
    apiFetch('capture-frame', {
      method: 'POST',
      body: JSON.stringify({ token: capTok, dataUrl: d.dataUrl }),
    }).then(function (r) {
      if (r && r.ok && STATE.activeItem && STATE.activeItem.token === capTok) {
        STATE.hasLiveFrame = true;
        if (!d.auto) {
          STATE.stageStatus = '已更新实时抓帧封面缓存';
          renderDrawerStatus();
        }
        if (STATE.drawerOpen && STATE.drawerTab === 'scene') renderDrawer();
      }
    }).catch(function () {});
  } else if (d.type === 'we:error') {
    triggerFallbackChain(layer, d.message || '渲染错误');
  } else if (d.type === 'we:stats' && currentLayer === layer) {
    var fpsVal = Math.round(d.fps || 0);
    STATE.stageFps = fpsVal;
    layer.lastStatsAt = Date.now();
    if (!effectivePaused() && !document.hidden && fpsVal <= 0) {
      layer.zeroFpsTicks = (layer.zeroFpsTicks || 0) + 1;
    } else {
      layer.zeroFpsTicks = 0;
    }
    renderDrawerStatus();
  }
});

// Resize, Parallax, Keyboard Peek (Alt+W), Auto-Pause + Recheck Guard
addListener(window, 'resize', updateMediaGeometry);

var lastPointerAt = 0;
addListener(window, 'pointermove', function (ev) {
  if (!STATE.live || !STATE.live.parallax || !currentLayer || currentLayer.kind !== 'scene' || effectivePaused()) return;
  var now = performance.now();
  if (now - lastPointerAt < 32) return;
  lastPointerAt = now;
  var rect = stageEl.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  var u = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
  var v = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height));
  postToLayer(currentLayer, { type: 'we:pointer', u: u, v: v, buttons: ev.buttons || 0 });
}, { passive: true });

addListener(window, 'keydown', function (ev) {
  if (ev.altKey && !ev.ctrlKey && !ev.metaKey && (ev.key === 'w' || ev.key === 'W')) {
    ev.preventDefault();
    togglePeek();
  } else if (ev.key === 'Escape' && (STATE.peek || STATE.drawerOpen)) {
    if (STATE.peek) togglePeek(false);
    else setDrawerOpen(false);
  }
});

function recomputeAutoPause() {
  var live = STATE.live;
  if (!live) return;
  if (!document.hidden && STATE.pendingHiddenScene && STATE.activeItem && live.enabled) {
    STATE.pendingHiddenScene = false;
    mountWallpaper(STATE.activeItem, true);
    return;
  }
  var shouldPause = false;
  if (isBrowserHoleActive()) shouldPause = true;
  if (live.pauseOnHidden && document.hidden) shouldPause = true;
  if (live.pauseOnBlur && !document.hasFocus()) shouldPause = true;
  if (shouldPause !== STATE.autoPaused) {
    STATE.autoPaused = shouldPause;
    syncPlaybackPause();
  }
  // Heartbeat stall detection + 1-shot resume self-heal for live scene iframes
  if (currentLayer && !currentLayer.destroyed && currentLayer.kind === 'scene' && STATE.sceneReady && !effectivePaused() && !document.hidden) {
    var staleMs = currentLayer.lastStatsAt > 0 ? (Date.now() - currentLayer.lastStatsAt) : 0;
    if (staleMs > 12000 || (currentLayer.zeroFpsTicks || 0) >= 3) {
      if (!currentLayer.stallHealed) {
        currentLayer.stallHealed = true;
        currentLayer.zeroFpsTicks = 0;
        currentLayer.lastStatsAt = Date.now();
        var healLayer = currentLayer;
        STATE.stageStatus = '检测到渲染卡顿，正在尝试自动恢复…';
        renderDrawerStatus();
        postToLayer(healLayer, { type: 'we:pause', paused: true });
        setTimeout(function () {
          if (currentLayer === healLayer && !healLayer.destroyed && !effectivePaused()) {
            postToLayer(healLayer, { type: 'we:pause', paused: false });
          }
        }, 80);
      } else {
        triggerFallbackChain(currentLayer, 'WebWallGL 心跳停滞');
      }
    }
  }
}
addListener(document, 'visibilitychange', recomputeAutoPause);
addListener(window, 'blur', recomputeAutoPause);
addListener(window, 'focus', recomputeAutoPause);
var recheckTimer = setInterval(recomputeAutoPause, 2500);
cleanups.push(function () { clearInterval(recheckTimer); });

// Battery-aware FPS step-down (P2-2)
if (typeof navigator !== 'undefined' && typeof navigator.getBattery === 'function') {
  navigator.getBattery().then(function (battery) {
    if (!STATE.mounted || !battery) return;
    var updateBattery = function () {
      var low = Boolean(!battery.charging && battery.level <= 0.35);
      if (low !== STATE.onBatteryLow) {
        STATE.onBatteryLow = low;
        var fpsNow = effectiveFps();
        postToScene({ type: 'we:set-fps', fps: fpsNow });
        postToWeb({ type: 'we:general', settings: { fps: fpsNow, volume: (STATE.live && STATE.live.volume) || 0 } });
        renderDrawerStatus();
      }
    };
    updateBattery();
    addListener(battery, 'chargingchange', updateBattery);
    addListener(battery, 'levelchange', updateBattery);
  }).catch(function () {});
}

var activeSidebarScrollEl = null;
function isInsideSidebarSplit(el) {
  if (!el || el === document || el === window) return false;
  try {
    return Boolean(
      (typeof el.getAttribute === 'function' && (
        el.getAttribute('data-testid') === 'conversation-list-sidebar'
        || el.getAttribute('data-testid') === 'sidebar-split'
      ))
      || (typeof el.closest === 'function' && el.closest('[data-testid="sidebar-split"], [data-testid="conversation-list-sidebar"]'))
    );
  } catch (_) {
    return false;
  }
}
function syncSidebarScrolledAttr(scrolled) {
  if (scrolled) document.documentElement.setAttribute('data-agy-we-sb-scrolled', '1');
  else document.documentElement.removeAttribute('data-agy-we-sb-scrolled');
}
addListener(document, 'scroll', function (ev) {
  var t = ev && ev.target;
  if (!t || typeof t.scrollTop !== 'number' || !isInsideSidebarSplit(t)) return;
  if (t.scrollTop > 2) {
    activeSidebarScrollEl = t;
    syncSidebarScrolledAttr(true);
  } else if (!activeSidebarScrollEl || t === activeSidebarScrollEl || !activeSidebarScrollEl.isConnected) {
    activeSidebarScrollEl = null;
    syncSidebarScrolledAttr(false);
  }
}, { capture: true, passive: true });

var lastBrowserHole = null;
function syncBrowserHoleState() {
  var hole = isBrowserHoleActive();
  if (hole) document.documentElement.setAttribute('data-agy-we-hole', '1');
  else document.documentElement.removeAttribute('data-agy-we-hole');
  if (hole && STATE.peek) togglePeek(false);
  if (hole !== lastBrowserHole) {
    lastBrowserHole = hole;
    if (STATE.live) applyLiveVisualVars();
    else stageEl.style.display = hole ? 'none' : stageEl.style.display;
    recomputeAutoPause();
  }
}
syncBrowserHoleState();
var bodyObserver = new MutationObserver(function () {
  syncHostThemeAttr();
  syncBrowserHoleState();
});
bodyObserver.observe(document.body, {
  attributes: true,
  attributeFilter: ['class', 'data-has-browser-hole', 'data-has-drawer-browser-hole'],
});
cleanups.push(function () { bodyObserver.disconnect(); });

// --- 3. Shadow DOM Floating Pill & Frosted Glass Control Drawer ---
var uiHost = document.createElement('div');
uiHost.id = 'agy-we-ui-root';
uiHost.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483000;';
document.body.appendChild(uiHost);
var shadow = uiHost.attachShadow({ mode: 'open' });

var UI_CSS = `
:host { all: initial; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; font-size: 12px; color: #f1f5f9; }
* { box-sizing: border-box; }
.pill {
  position: fixed; right: 16px; bottom: 14px; pointer-events: auto;
  -webkit-app-region: no-drag;
  display: flex; align-items: center; gap: 4px; padding: 4px 6px;
  border-radius: 999px;
  background: rgba(15, 20, 32, 0.78);
  border: 1px solid rgba(255, 255, 255, 0.16);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
  backdrop-filter: blur(14px) saturate(140%);
  -webkit-backdrop-filter: blur(14px) saturate(140%);
}
.pill-btn {
  border: none; background: transparent; color: #e2e8f0; cursor: pointer;
  padding: 4px 8px; border-radius: 999px; font-size: 11px; font-weight: 500;
  display: inline-flex; align-items: center; gap: 4px; transition: background 0.14s;
}
.pill-btn:hover { background: rgba(255, 255, 255, 0.12); }
.pill-btn.active { background: #6366f1; color: #fff; }
.drawer {
  position: fixed; top: 44px; right: 14px; bottom: 56px; width: 410px; max-width: calc(100vw - 28px);
  pointer-events: auto; -webkit-app-region: no-drag; display: none; flex-direction: column;
  border-radius: 14px; overflow: hidden;
  background: rgba(14, 18, 28, 0.88);
  border: 1px solid rgba(255, 255, 255, 0.16);
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.55);
  backdrop-filter: blur(22px) saturate(140%);
  -webkit-backdrop-filter: blur(22px) saturate(140%);
}
.drawer.open { display: flex; }
.d-head {
  padding: 10px 12px; display: flex; align-items: center; justify-content: space-between;
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
  background: rgba(255, 255, 255, 0.03);
}
.d-title { font-weight: 600; font-size: 13px; display: flex; align-items: center; gap: 6px; }
.dot { width: 8px; height: 8px; border-radius: 50%; background: linear-gradient(135deg,#38bdf8,#6366f1,#ec4899); }
.d-tabs {
  display: flex; gap: 4px; padding: 8px 10px; border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}
.d-tab {
  flex: 1; border: none; background: transparent; color: #94a3b8; cursor: pointer;
  padding: 6px 6px; border-radius: 8px; font-size: 11px; font-weight: 500;
}
.d-tab:hover { color: #f8fafc; background: rgba(255, 255, 255, 0.06); }
.d-tab.active { background: rgba(99, 102, 241, 0.28); color: #fff; border: 1px solid rgba(129, 140, 248, 0.45); }
.d-body { flex: 1; min-height: 0; overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 10px; }
.d-foot {
  padding: 7px 12px; border-top: 1px solid rgba(255, 255, 255, 0.08);
  font-size: 11px; color: #94a3b8; display: flex; justify-content: space-between; align-items: center;
}
.card {
  background: rgba(255, 255, 255, 0.05); border: 1px solid rgba(255, 255, 255, 0.09);
  border-radius: 10px; padding: 10px; display: flex; flex-direction: column; gap: 8px;
}
.card-h { font-size: 12px; font-weight: 600; display: flex; justify-content: space-between; align-items: center; }
.row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.row-between { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.btn {
  border: 1px solid rgba(255, 255, 255, 0.16); background: rgba(255, 255, 255, 0.08); color: #f1f5f9;
  padding: 5px 10px; border-radius: 7px; font-size: 11px; cursor: pointer; white-space: nowrap;
}
.btn:hover { border-color: #818cf8; background: rgba(99, 102, 241, 0.22); }
.btn.primary { background: #6366f1; border-color: #6366f1; color: #fff; }
.btn.danger { border-color: rgba(248, 113, 113, 0.5); color: #fca5a5; }
.btn.active { background: #6366f1; border-color: #818cf8; color: #fff; }
.seg { display: flex; gap: 4px; width: 100%; }
.seg .btn { flex: 1; text-align: center; }
.input, .select {
  background: rgba(15, 23, 42, 0.72); border: 1px solid rgba(255, 255, 255, 0.15);
  color: #f1f5f9; border-radius: 7px; padding: 5px 8px; font-size: 11px; outline: none;
}
.input:focus, .select:focus { border-color: #818cf8; }
.slider-row { display: flex; flex-direction: column; gap: 3px; }
.slider-lbl { display: flex; justify-content: space-between; font-size: 11px; color: #cbd5e1; }
input[type="range"] { width: 100%; accent-color: #6366f1; cursor: pointer; }
.grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.wp {
  position: relative; border-radius: 9px; overflow: hidden; cursor: pointer;
  background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.1);
  transition: border-color 0.12s, transform 0.12s;
}
.wp:hover { border-color: #818cf8; transform: translateY(-1px); }
.wp.selected { border-color: #38bdf8; box-shadow: 0 0 0 1px #38bdf8; }
.wp-img { width: 100%; aspect-ratio: 16/10; object-fit: cover; display: block; background: #0b1020; }
.wp-tag {
  position: absolute; top: 5px; left: 5px; font-size: 9px; font-weight: 600; text-transform: uppercase;
  padding: 1px 5px; border-radius: 999px; background: rgba(15, 23, 42, 0.8); color: #e2e8f0;
}
.wp-acts { position: absolute; top: 4px; right: 4px; display: flex; gap: 3px; }
.wp-act {
  width: 20px; height: 20px; border-radius: 50%; border: none; cursor: pointer;
  background: rgba(15, 23, 42, 0.78); color: #f8fafc; font-size: 11px; padding: 0;
}
.wp-act.fav { color: #fbbf24; }
.wp-name { padding: 5px 7px; font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.muted { color: #94a3b8; font-size: 11px; }
`;

var uiStyle = document.createElement('style');
uiStyle.textContent = UI_CSS;
shadow.appendChild(uiStyle);

var pillEl = document.createElement('div');
pillEl.className = 'pill';
shadow.appendChild(pillEl);

var drawerEl = document.createElement('div');
drawerEl.className = 'drawer';
shadow.appendChild(drawerEl);

function el(tag, attrs, children) {
  var node = document.createElement(tag);
  if (attrs) {
    for (var k in attrs) {
      if (k === 'className') node.className = attrs[k];
      else if (k === 'text') node.textContent = attrs[k];
      else if (k === 'style' && typeof attrs[k] === 'object') Object.assign(node.style, attrs[k]);
      else if (k.startsWith('on') && typeof attrs[k] === 'function') node.addEventListener(k.slice(2).toLowerCase(), attrs[k]);
      else if (attrs[k] !== undefined && attrs[k] !== null) node.setAttribute(k, String(attrs[k]));
    }
  }
  if (Array.isArray(children)) {
    for (var i = 0; i < children.length; i += 1) {
      if (children[i]) node.appendChild(children[i]);
    }
  }
  return node;
}

function togglePeek(force) {
  STATE.peek = typeof force === 'boolean' ? force : !STATE.peek;
  if (STATE.peek) document.documentElement.setAttribute('data-agy-we-peek', '1');
  else document.documentElement.removeAttribute('data-agy-we-peek');
  renderFloatingPill();
}

function setDrawerOpen(open) {
  STATE.drawerOpen = Boolean(open);
  drawerEl.classList.toggle('open', STATE.drawerOpen);
  if (STATE.drawerOpen) {
    if (!STATE.items.length) fetchWallpapers();
    renderDrawer();
  }
  renderFloatingPill();
}

function renderFloatingPill() {
  pillEl.innerHTML = '';
  pillEl.appendChild(el('button', {
    className: 'pill-btn' + (STATE.drawerOpen ? ' active' : ''),
    text: '壁纸',
    title: '打开 Wallpaper Engine 控制台',
    onClick: function () { setDrawerOpen(!STATE.drawerOpen); },
  }));
  pillEl.appendChild(el('button', {
    className: 'pill-btn' + (STATE.peek ? ' active' : ''),
    text: STATE.peek ? '退出纯享' : '纯享',
    title: '隐藏界面欣赏完整壁纸 (Alt+W)',
    onClick: function () { togglePeek(); },
  }));
  pillEl.appendChild(el('button', {
    className: 'pill-btn',
    text: effectivePaused() ? '继续' : '暂停',
    title: '暂停或继续动态壁纸',
    onClick: function () {
      STATE.manualPaused = !STATE.manualPaused;
      syncPlaybackPause();
    },
  }));
}

var footStatusNode = null;
function renderDrawerStatus() {
  if (!footStatusNode) return;
  var txt = STATE.stageStatus + (STATE.stageFps > 0 ? ' · ' + STATE.stageFps + ' FPS' : '');
  footStatusNode.textContent = txt;
}

var pendingLivePatch = {};
var livePersistTimer = null;
function flushLivePersist() {
  if (livePersistTimer) { clearTimeout(livePersistTimer); livePersistTimer = null; }
  var keys = Object.keys(pendingLivePatch);
  if (keys.length === 0) return;
  var body = pendingLivePatch;
  pendingLivePatch = {};
  apiFetch('live', { method: 'POST', body: JSON.stringify(body) }).catch(function () {});
}
function scheduleLivePersist(patch, immediate) {
  Object.assign(pendingLivePatch, patch);
  if (immediate) { flushLivePersist(); return; }
  if (livePersistTimer) clearTimeout(livePersistTimer);
  livePersistTimer = setTimeout(flushLivePersist, 160);
}
cleanups.push(function () { if (livePersistTimer) clearTimeout(livePersistTimer); });

function patchLive(patch, opts) {
  var o = typeof opts === 'boolean' ? { reloadScene: opts } : (opts || {});
  var shouldReload = Boolean(o.reloadScene);
  var shouldRerender = o.rerender !== false;
  var isImmediate = Boolean(o.immediate !== undefined ? o.immediate : shouldRerender);
  var wasEnabled = Boolean(STATE.live && STATE.live.enabled);
  STATE.live = Object.assign({}, STATE.live || {}, patch);
  var nowEnabled = Boolean(STATE.live.enabled);
  applyLiveVisualVars();
  if (!wasEnabled && nowEnabled && STATE.activeItem && !currentLayer && !pendingLayer) {
    mountWallpaper(STATE.activeItem, true);
  }
  if (patch.fps !== undefined || patch.batterySaver !== undefined) {
    var fpsNow = effectiveFps();
    postToScene({ type: 'we:set-fps', fps: fpsNow });
    postToWeb({ type: 'we:general', settings: { fps: fpsNow, volume: STATE.live.volume || 0 } });
  }
  if (patch.volume !== undefined) {
    postToScene({ type: 'we:set-volume', volume: patch.volume });
    postToWeb({ type: 'we:general', settings: { fps: effectiveFps(), volume: patch.volume } });
    if (currentLayer && currentLayer.mediaEl && currentLayer.mediaEl.tagName === 'VIDEO') {
      currentLayer.mediaEl.muted = patch.volume <= 0;
      currentLayer.mediaEl.volume = patch.volume;
    }
    if (pendingLayer && pendingLayer.mediaEl && pendingLayer.mediaEl.tagName === 'VIDEO') {
      pendingLayer.mediaEl.muted = patch.volume <= 0;
      pendingLayer.mediaEl.volume = patch.volume;
    }
  }
  if (shouldReload && nowEnabled && STATE.activeItem) mountWallpaper(STATE.activeItem, true);
  scheduleLivePersist(patch, isImmediate);
  if (shouldRerender && STATE.drawerOpen && STATE.drawerTab !== 'library') renderDrawer();
}

function syncLibrarySelectionUi() {
  var activeTok = STATE.activeItem ? STATE.activeItem.token : null;
  var cards = drawerEl.querySelectorAll('.wp[data-token]');
  for (var i = 0; i < cards.length; i += 1) {
    cards[i].classList.toggle('selected', Boolean(activeTok && cards[i].getAttribute('data-token') === activeTok));
  }
  renderDrawerStatus();
}

function selectWallpaper(token) {
  apiFetch('select', { method: 'POST', body: JSON.stringify({ token: token }) }).then(function (res) {
    STATE.activeItem = res.activeItem || null;
    STATE.live = res.live || STATE.live;
    STATE.propsSchema = res.properties || {};
    STATE.propOverrides = res.overrides || {};
    STATE.webStorage = res.webStorage || {};
    STATE.hasLiveFrame = Boolean(res.hasLiveFrame);
    if (res.sceneLiveFailures) STATE.sceneLiveFailures = res.sceneLiveFailures;
    mountWallpaper(STATE.activeItem, true);
    if (STATE.drawerOpen && STATE.drawerTab === 'library') syncLibrarySelectionUi();
    else if (STATE.drawerOpen) renderDrawer();
  }).catch(function (err) {
    STATE.stageStatus = '切换失败：' + err.message;
    renderDrawerStatus();
  });
}

function fetchWallpapers(rescan) {
  var q = new URLSearchParams({
    search: STATE.search || '',
    type: STATE.filterType || 'all',
    limit: '200',
    rescan: rescan ? '1' : '0',
  });
  apiFetch('wallpapers?' + q.toString()).then(function (res) {
    STATE.items = res.items || [];
    STATE.counts = res.counts || {};
    if (STATE.drawerOpen && STATE.drawerTab === 'library') renderDrawer();
  }).catch(function () {});
}

function makeSlider(label, val, min, max, step, fmt, onInput, onCommit) {
  var valNode = el('span', { text: fmt(val) });
  var inp = el('input', { type: 'range', min: min, max: max, step: step, value: val });
  inp.addEventListener('input', function () {
    var n = Number(inp.value);
    valNode.textContent = fmt(n);
    onInput(n);
  });
  inp.addEventListener('change', function () {
    var n = Number(inp.value);
    valNode.textContent = fmt(n);
    if (typeof onCommit === 'function') onCommit(n);
  });
  return el('div', { className: 'slider-row' }, [
    el('div', { className: 'slider-lbl' }, [el('span', { text: label }), valNode]),
    inp,
  ]);
}

function renderDrawer() {
  drawerEl.innerHTML = '';
  var live = STATE.live || {};

  // Header
  drawerEl.appendChild(el('div', { className: 'd-head' }, [
    el('div', { className: 'd-title' }, [el('span', { className: 'dot' }), el('span', { text: 'Wallpaper Engine Live' })]),
    el('div', { className: 'row' }, [
      el('button', {
        className: 'btn' + (live.enabled ? ' active' : ''),
        text: live.enabled ? '已开启' : '已关闭',
        onClick: function () { patchLive({ enabled: !live.enabled }); },
      }),
      el('button', { className: 'btn', text: '×', onClick: function () { setDrawerOpen(false); } }),
    ]),
  ]));

  // Tabs
  var tabs = [
    ['display', '显示与玻璃'],
    ['library', '壁纸库'],
    ['scene', '场景与播放'],
    ['manage', '轮播与管理'],
  ];
  drawerEl.appendChild(el('div', { className: 'd-tabs' }, tabs.map(function (t) {
    return el('button', {
      className: 'd-tab' + (STATE.drawerTab === t[0] ? ' active' : ''),
      text: t[1],
      onClick: function () {
        STATE.drawerTab = t[0];
        if (t[0] === 'library' && !STATE.items.length) fetchWallpapers();
        renderDrawer();
      },
    });
  })));

  var body = el('div', { className: 'd-body' });

  if (STATE.drawerTab === 'display') {
    var clarity = live.textClarity === 'off' || live.textClarity === 'strong' || live.textClarity === 'stroke' ? live.textClarity : 'halo';
    var respOn = live.responseGlass !== false;
    var contrastOn = live.textContrast !== false;

    // Full-screen auto-fit framing (cover only)
    body.appendChild(el('div', { className: 'card' }, [
      el('div', { className: 'card-h' }, [
        el('span', { text: '全屏自动适应构图' }),
        el('span', { className: 'muted', text: '全屏铺满' }),
      ]),
      makeSlider(
        '纵向构图焦点 (focalY)',
        live.focalY !== undefined ? live.focalY : 0.5,
        0, 1, 0.02,
        function (v) { return Math.round(v * 100) + '%'; },
        function (v) { patchLive({ fit: 'cover', focalY: v }, { rerender: false }); },
        function (v) { patchLive({ fit: 'cover', focalY: v }, { rerender: false, immediate: true }); },
      ),
    ]));

    // Text Clarity & Readability card
    body.appendChild(el('div', { className: 'card' }, [
      el('div', { className: 'card-h' }, [
        el('span', { text: '文字清晰增强' }),
        el('span', { className: 'muted', text: '不模糊代码块' }),
      ]),
      el('div', { className: 'row-between' }, [
        el('span', { className: 'muted', text: '文字光晕 / 描边' }),
        el('div', { className: 'row' }, [
          el('button', { className: 'btn' + (clarity === 'off' ? ' active' : ''), text: '关闭', onClick: function () { patchLive({ textClarity: 'off' }); } }),
          el('button', { className: 'btn' + (clarity === 'halo' ? ' active' : ''), text: '柔和', onClick: function () { patchLive({ textClarity: 'halo' }); } }),
          el('button', { className: 'btn' + (clarity === 'strong' ? ' active' : ''), text: '强效', onClick: function () { patchLive({ textClarity: 'strong' }); } }),
          el('button', { className: 'btn' + (clarity === 'stroke' ? ' active' : ''), text: '描边', onClick: function () { patchLive({ textClarity: 'stroke' }); } }),
        ]),
      ]),
      el('div', { className: 'row-between' }, [
        el('span', { className: 'muted', text: 'AI 回复阅读底板' }),
        el('button', {
          className: 'btn' + (respOn ? ' active' : ''),
          text: respOn ? '已开启' : '已关闭',
          onClick: function () { patchLive({ responseGlass: !respOn }); },
        }),
      ]),
      respOn ? makeSlider(
        '阅读底板不透明度',
        live.responseGlassAlpha !== undefined ? live.responseGlassAlpha : 0.58,
        0, 0.92, 0.02,
        function (v) { return Math.round(v * 100) + '%'; },
        function (v) { patchLive({ responseGlassAlpha: v }, { rerender: false }); },
        function (v) { patchLive({ responseGlassAlpha: v }, { rerender: false, immediate: true }); },
      ) : null,
      el('div', { className: 'row-between' }, [
        el('span', { className: 'muted', text: '增强次要文字对比度' }),
        el('button', {
          className: 'btn' + (contrastOn ? ' active' : ''),
          text: contrastOn ? '已开启' : '已关闭',
          onClick: function () { patchLive({ textContrast: !contrastOn }); },
        }),
      ]),
    ]));

    // Quick presets
    body.appendChild(el('div', { className: 'card' }, [
      el('div', { className: 'card-h' }, [el('span', { text: '一键外观预设' }), el('span', { className: 'muted', text: 'Alt+W 纯享预览' })]),
      el('div', { className: 'seg' }, [
        el('button', {
          className: 'btn',
          text: '原厂一体',
          onClick: function () {
            patchLive({ fit: 'cover', veilAlpha: 0.34, sidebarDelta: 0.06, cardAlpha: 0.72, glassBlur: 12, wallpaperBlur: 0, brightness: 1, opacity: 1, textClarity: 'halo', responseGlass: true, responseGlassAlpha: 0.58, textContrast: true });
          },
        }),
        el('button', {
          className: 'btn',
          text: '清透全屏',
          onClick: function () {
            patchLive({ fit: 'cover', veilAlpha: 0.16, sidebarDelta: 0.02, cardAlpha: 0.62, glassBlur: 10, wallpaperBlur: 0, brightness: 1, opacity: 1, textClarity: 'strong', responseGlass: true, responseGlassAlpha: 0.48, textContrast: true });
          },
        }),
        el('button', {
          className: 'btn',
          text: '柔和磨砂',
          onClick: function () {
            patchLive({ fit: 'cover', veilAlpha: 0.44, sidebarDelta: 0.08, cardAlpha: 0.78, glassBlur: 14, wallpaperBlur: 6, brightness: 0.96, opacity: 1, textClarity: 'halo', responseGlass: true, responseGlassAlpha: 0.66, textContrast: true });
          },
        }),
      ]),
    ]));

    // Glass & Wallpaper sliders (all continuously draggable)
    body.appendChild(el('div', { className: 'card' }, [
      el('div', { className: 'card-h' }, [el('span', { text: '界面一体柔雾与玻璃质感' })]),
      makeSlider('整窗柔雾底色 (veilAlpha)', live.veilAlpha !== undefined ? live.veilAlpha : 0.34, 0, 0.90, 0.02, function (v) { return Math.round(v * 100) + '%'; }, function (v) { patchLive({ veilAlpha: v }, { rerender: false }); }, function (v) { patchLive({ veilAlpha: v }, { rerender: false, immediate: true }); }),
      makeSlider('侧栏轻微区分 (sidebarDelta)', live.sidebarDelta !== undefined ? live.sidebarDelta : 0.06, 0, 0.40, 0.01, function (v) { return Math.round(v * 100) + '%'; }, function (v) { patchLive({ sidebarDelta: v }, { rerender: false }); }, function (v) { patchLive({ sidebarDelta: v }, { rerender: false, immediate: true }); }),
      makeSlider('卡片 / 输入框不透明度 (cardAlpha)', live.cardAlpha !== undefined ? live.cardAlpha : 0.72, 0.15, 0.98, 0.02, function (v) { return Math.round(v * 100) + '%'; }, function (v) { patchLive({ cardAlpha: v }, { rerender: false }); }, function (v) { patchLive({ cardAlpha: v }, { rerender: false, immediate: true }); }),
      makeSlider('卡片玻璃模糊 (glassBlur)', live.glassBlur !== undefined ? live.glassBlur : 12, 0, 24, 1, function (v) { return v + 'px'; }, function (v) { patchLive({ glassBlur: v }, { rerender: false }); }, function (v) { patchLive({ glassBlur: v }, { rerender: false, immediate: true }); }),
    ]));

    body.appendChild(el('div', { className: 'card' }, [
      el('div', { className: 'card-h' }, [el('span', { text: '壁纸画面参数' })]),
      makeSlider('壁纸透明度', live.opacity ?? 1, 0.2, 1, 0.02, function (v) { return Math.round(v * 100) + '%'; }, function (v) { patchLive({ opacity: v }, { rerender: false }); }, function (v) { patchLive({ opacity: v }, { rerender: false, immediate: true }); }),
      makeSlider('壁纸亮度', live.brightness ?? 1, 0.3, 1.4, 0.02, function (v) { return Math.round(v * 100) + '%'; }, function (v) { patchLive({ brightness: v }, { rerender: false }); }, function (v) { patchLive({ brightness: v }, { rerender: false, immediate: true }); }),
      makeSlider('壁纸柔化 (wallpaperBlur)', live.wallpaperBlur ?? 0, 0, 20, 1, function (v) { return v + 'px'; }, function (v) { patchLive({ wallpaperBlur: v }, { rerender: false }); }, function (v) { patchLive({ wallpaperBlur: v }, { rerender: false, immediate: true }); }),
    ]));
  }

  if (STATE.drawerTab === 'library') {
    var searchInput = el('input', { className: 'input', placeholder: '搜索标题 / 工坊 ID / 标签…', value: STATE.search, style: { flex: '1' } });
    searchInput.addEventListener('input', function () {
      STATE.search = searchInput.value;
      fetchWallpapers();
    });
    body.appendChild(el('div', { className: 'row' }, [
      searchInput,
      el('button', {
        className: 'btn primary',
        text: '同步桌面',
        onClick: function () {
          apiFetch('sync-desktop', { method: 'POST', body: JSON.stringify({ apply: true }) }).then(function (res) {
            STATE.desktop = res.desktop || STATE.desktop;
            if (res.activeItem) {
              STATE.activeItem = res.activeItem;
              STATE.propsSchema = res.properties || {};
              STATE.propOverrides = res.overrides || {};
              STATE.webStorage = res.webStorage || {};
              STATE.hasLiveFrame = Boolean(res.hasLiveFrame);
              if (res.sceneLiveFailures) STATE.sceneLiveFailures = res.sceneLiveFailures;
              mountWallpaper(STATE.activeItem, true);
              renderDrawer();
            }
          }).catch(function () {});
        },
      }),
      el('button', { className: 'btn', text: '刷新', onClick: function () { fetchWallpapers(true); } }),
    ]));

    var filters = [['all', '全部'], ['favorites', '收藏'], ['scene', 'Scene'], ['video', 'Video'], ['web', 'Web'], ['picture', '图片']];
    body.appendChild(el('div', { className: 'row' }, filters.map(function (f) {
      var c = STATE.counts && typeof STATE.counts[f[0]] === 'number' ? ' (' + STATE.counts[f[0]] + ')' : '';
      return el('button', {
        className: 'btn' + (STATE.filterType === f[0] ? ' active' : ''),
        text: f[1] + c,
        onClick: function () { STATE.filterType = f[0]; fetchWallpapers(); },
      });
    })));

    var playlistSet = new Set((STATE.rotation && STATE.rotation.playlist) || []);
    var grid = el('div', { className: 'grid' });
    STATE.items.forEach(function (it) {
      var selected = STATE.activeItem && STATE.activeItem.token === it.token;
      var inPl = playlistSet.has(it.token);
      var card = el('div', {
        className: 'wp' + (selected ? ' selected' : ''),
        'data-token': it.token,
        onClick: function () { selectWallpaper(it.token); },
      }, [
        el('img', { className: 'wp-img', src: API_BASE + '/preview/' + encodeURIComponent(it.token), loading: 'lazy', alt: it.title }),
        el('span', { className: 'wp-tag', text: it.type }),
        el('div', { className: 'wp-acts' }, [
          el('button', {
            className: 'wp-act' + (it.favorite ? ' fav' : ''),
            text: it.favorite ? '★' : '☆',
            title: '收藏',
            onClick: function (ev) {
              ev.stopPropagation();
              apiFetch('favorite', { method: 'POST', body: JSON.stringify({ token: it.token }) }).then(function () { fetchWallpapers(); });
            },
          }),
          el('button', {
            className: 'wp-act',
            text: inPl ? '✓' : '+',
            title: inPl ? '移出轮播' : '加入轮播',
            onClick: function (ev) {
              ev.stopPropagation();
              apiFetch('rotation', { method: 'POST', body: JSON.stringify({ action: inPl ? 'remove' : 'add', token: it.token }) }).then(function (r) {
                STATE.rotation = r.rotation;
                renderDrawer();
              });
            },
          }),
        ]),
        el('div', { className: 'wp-name', text: it.title, title: it.title }),
      ]);
      grid.appendChild(card);
    });
    body.appendChild(grid);
  }

  if (STATE.drawerTab === 'scene') {
    var activeFailure = STATE.activeItem && STATE.sceneLiveFailures && STATE.sceneLiveFailures[STATE.activeItem.token];
    if (activeFailure) {
      body.appendChild(el('div', { className: 'card', style: { borderColor: 'rgba(251, 191, 36, 0.45)' } }, [
        el('div', { className: 'card-h' }, [
          el('span', { text: '已自动降级为高清静态原图' }),
          el('span', { className: 'muted', text: '防 GPU 崩溃' }),
        ]),
        el('div', { className: 'muted', text: '上次动态渲染异常：' + (activeFailure.reason || '未知错误') }),
        el('div', { className: 'row' }, [
          el('button', {
            className: 'btn',
            text: '清除记录并重试动态渲染',
            onClick: function () { clearSceneFailure(STATE.activeItem.token, true); },
          }),
        ]),
      ]));
    }
    body.appendChild(el('div', { className: 'card' }, [
      el('div', { className: 'card-h' }, [
        el('span', { text: STATE.activeItem ? STATE.activeItem.title : '未选择壁纸' }),
        el('span', { className: 'muted', text: STATE.activeItem ? STATE.activeItem.type.toUpperCase() : '' }),
      ]),
      el('div', { className: 'row-between' }, [
        el('span', { className: 'muted', text: '渲染帧率上限' }),
        el('div', { className: 'row' }, [15, 30, 60].map(function (f) {
          return el('button', {
            className: 'btn' + (live.fps === f ? ' active' : ''),
            text: f + ' FPS',
            onClick: function () { patchLive({ fps: f }); },
          });
        })),
      ]),
      el('div', { className: 'row-between' }, [
        el('span', { className: 'muted', text: '画面清晰度' }),
        el('div', { className: 'row' }, [['native', '原生高清'], ['balanced', '平衡省电']].map(function (q) {
          var curQ = live.renderQuality || 'native';
          return el('button', {
            className: 'btn' + (curQ === q[0] ? ' active' : ''),
            text: q[1],
            onClick: function () { patchLive({ renderQuality: q[0] }, true); },
          });
        })),
      ]),
      el('div', { className: 'row-between' }, [
        el('span', { className: 'muted', text: '场景抗锯齿' }),
        el('div', { className: 'row' }, [['off', '关闭'], ['fxaa', 'FXAA']].map(function (a) {
          var curA = live.antiAliasing === 'fxaa' ? 'fxaa' : 'off';
          return el('button', {
            className: 'btn' + (curA === a[0] ? ' active' : ''),
            text: a[1],
            onClick: function () { patchLive({ antiAliasing: a[0] }, true); },
          });
        })),
      ]),
      el('div', { className: 'row-between' }, [
        el('span', { className: 'muted', text: 'SceneScript 权限' }),
        el('div', { className: 'row' }, [['trusted', '完整'], ['isolated', '隔离'], ['off', '关闭']].map(function (t) {
          return el('button', {
            className: 'btn' + ((live.scriptTrust || 'trusted') === t[0] ? ' active' : ''),
            text: t[1],
            onClick: function () { patchLive({ scriptTrust: t[0] }, true); },
          });
        })),
      ]),
      makeSlider('壁纸音量', live.volume ?? 0, 0, 1, 0.05, function (v) { return Math.round(v * 100) + '%'; }, function (v) { patchLive({ volume: v }, { rerender: false }); }, function (v) { patchLive({ volume: v }, { rerender: false, immediate: true }); }),
      el('div', { className: 'row' }, [
        el('button', { className: 'btn' + (live.parallax ? ' active' : ''), text: '鼠标视差：' + (live.parallax ? '开' : '关'), onClick: function () { patchLive({ parallax: !live.parallax }); } }),
        el('button', { className: 'btn' + (live.pauseOnHidden ? ' active' : ''), text: '隐藏暂停：' + (live.pauseOnHidden ? '开' : '关'), onClick: function () { patchLive({ pauseOnHidden: !live.pauseOnHidden }); } }),
        el('button', { className: 'btn' + (live.pauseOnBlur ? ' active' : ''), text: '失焦暂停：' + (live.pauseOnBlur ? '开' : '关'), onClick: function () { patchLive({ pauseOnBlur: !live.pauseOnBlur }); } }),
        el('button', { className: 'btn' + (live.batterySaver !== false ? ' active' : ''), text: '省电降帧：' + (live.batterySaver !== false ? '开' : '关'), onClick: function () { patchLive({ batterySaver: live.batterySaver === false }); } }),
        el('button', { className: 'btn' + (live.autoCaptureCover !== false ? ' active' : ''), text: '自动抓帧封面：' + (live.autoCaptureCover !== false ? '开' : '关'), onClick: function () { patchLive({ autoCaptureCover: live.autoCaptureCover === false }); } }),
      ]),
      STATE.activeItem && STATE.activeItem.type === 'scene' ? el('div', { className: 'row' }, [
        el('button', {
          className: 'btn',
          text: '重新截取封面',
          onClick: function () {
            if (currentLayer && currentLayer.kind === 'scene') {
              postToLayer(currentLayer, { type: 'we:capture', maxDim: 1280, auto: false });
            } else {
              STATE.stageStatus = '当前不在实时场景渲染模式，无法重新截帧';
              renderDrawerStatus();
            }
          },
        }),
        STATE.hasLiveFrame ? el('button', {
          className: 'btn',
          text: '清除抓帧缓存',
          onClick: function () {
            var tok = STATE.activeItem && STATE.activeItem.token;
            if (!tok) return;
            apiFetch('capture-frame', { method: 'POST', body: JSON.stringify({ token: tok, clear: true }) }).then(function () {
              STATE.hasLiveFrame = false;
              STATE.stageStatus = '已清除该壁纸的实时抓帧缓存';
              renderDrawer();
            }).catch(function () {});
          },
        }) : null,
      ]) : null,
    ]));

    // Dynamic WE project.json properties
    var propKeys = Object.keys(STATE.propsSchema || {});
    var propCard = el('div', { className: 'card' }, [
      el('div', { className: 'card-h' }, [el('span', { text: '壁纸自定义属性' }), el('span', { className: 'muted', text: propKeys.length + ' 项' })]),
    ]);
    if (propKeys.length === 0) {
      propCard.appendChild(el('div', { className: 'muted', text: '当前壁纸未声明可调属性。' }));
    } else {
      propKeys.slice(0, 24).forEach(function (k) {
        var def = STATE.propsSchema[k];
        var val = STATE.propOverrides[k] !== undefined ? STATE.propOverrides[k] : def.value;
        var propPersistTimer = null;
        var saveProp = function (nextVal, immediate) {
          STATE.propOverrides[k] = nextVal;
          var single = {};
          single[k] = nextVal;
          postToScene({ type: 'we:props', properties: single });
          var webSingle = {};
          webSingle[k] = { value: nextVal };
          postToWeb({ type: 'we:properties', properties: webSingle });
          if (STATE.activeItem) {
            var tok = STATE.activeItem.token;
            var send = function () {
              apiFetch('props/' + encodeURIComponent(tok), {
                method: 'POST',
                body: JSON.stringify({ values: single }),
              }).catch(function () {});
            };
            if (propPersistTimer) clearTimeout(propPersistTimer);
            if (immediate) send();
            else propPersistTimer = setTimeout(send, 160);
          }
        };
        if (def.type === 'bool') {
          var cb = el('input', { type: 'checkbox' });
          cb.checked = Boolean(val);
          cb.addEventListener('change', function () { saveProp(cb.checked, true); });
          propCard.appendChild(el('label', { className: 'row-between', style: { cursor: 'pointer' } }, [el('span', { text: def.text || k }), cb]));
        } else if (def.type === 'slider') {
          var min = typeof def.min === 'number' ? def.min : 0;
          var max = typeof def.max === 'number' ? def.max : 100;
          var step = typeof def.step === 'number' ? def.step : (max - min <= 2 ? 0.01 : 1);
          propCard.appendChild(makeSlider(def.text || k, Number(val ?? min), min, max, step, function (n) { return n.toFixed(step < 1 ? 2 : 0); }, function (n) { saveProp(n, false); }, function (n) { saveProp(n, true); }));
        } else if (def.type === 'combo' && Array.isArray(def.options)) {
          var sel = el('select', { className: 'select' });
          def.options.forEach(function (opt) {
            var o = el('option', { value: opt.value, text: opt.label });
            if (String(opt.value) === String(val)) o.selected = true;
            sel.appendChild(o);
          });
          sel.addEventListener('change', function () { saveProp(sel.value, true); });
          propCard.appendChild(el('div', { className: 'row-between' }, [el('span', { text: def.text || k }), sel]));
        }
      });
    }
    body.appendChild(propCard);
  }

  if (STATE.drawerTab === 'manage') {
    var rot = STATE.rotation || { enabled: false, intervalMinutes: 30, shuffle: false, playlist: [] };
    var intervalSel = el('select', { className: 'select' });
    [5, 15, 30, 60].forEach(function (m) {
      var o = el('option', { value: m, text: m + ' 分钟' });
      if (rot.intervalMinutes === m) o.selected = true;
      intervalSel.appendChild(o);
    });
    intervalSel.addEventListener('change', function () {
      apiFetch('rotation', { method: 'POST', body: JSON.stringify({ action: 'configure', intervalMinutes: Number(intervalSel.value) }) }).then(function (r) {
        STATE.rotation = r.rotation;
        renderDrawer();
      });
    });

    body.appendChild(el('div', { className: 'card' }, [
      el('div', { className: 'card-h' }, [el('span', { text: '定时轮播' }), el('span', { className: 'muted', text: (rot.playlist || []).length + ' 张' })]),
      el('div', { className: 'row' }, [
        el('button', {
          className: 'btn' + (rot.enabled ? ' active' : ''),
          text: rot.enabled ? '轮播运行中' : '开启轮播',
          onClick: function () {
            apiFetch('rotation', { method: 'POST', body: JSON.stringify({ action: 'toggle', enabled: !rot.enabled }) }).then(function (r) {
              STATE.rotation = r.rotation;
              renderDrawer();
            });
          },
        }),
        intervalSel,
        el('button', {
          className: 'btn primary',
          text: '立即下一张',
          onClick: function () {
            apiFetch('rotation', { method: 'POST', body: JSON.stringify({ action: 'next' }) }).then(function (r) {
              STATE.rotation = r.rotation;
              if (r.sceneLiveFailures) STATE.sceneLiveFailures = r.sceneLiveFailures;
              if (r.activeItem) {
                STATE.activeItem = r.activeItem;
                STATE.propsSchema = r.properties || {};
                STATE.propOverrides = r.overrides || {};
                STATE.webStorage = r.webStorage || {};
                STATE.hasLiveFrame = Boolean(r.hasLiveFrame);
                mountWallpaper(STATE.activeItem, true);
              }
              renderDrawer();
            });
          },
        }),
      ]),
    ]));

    body.appendChild(el('div', { className: 'card' }, [
      el('div', { className: 'card-h' }, [el('span', { text: '完整预设快照' }), el('span', { className: 'muted', text: 'schemaVersion v1' })]),
      el('div', { className: 'muted', text: '包含外观、live 与轮播参数（自动排除本机路径、令牌与 activeToken）。' }),
      el('div', { className: 'row' }, [
        el('button', {
          className: 'btn',
          text: '导出完整预设',
          onClick: function () {
            apiFetch('preset').then(function (snap) {
              var blob = new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json' });
              var url = URL.createObjectURL(blob);
              var a = document.createElement('a');
              a.href = url;
              a.download = 'agy-wallpaper-preset.json';
              a.click();
              setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
            }).catch(function (err) {
              STATE.stageStatus = '导出失败：' + err.message;
              renderDrawerStatus();
            });
          },
        }),
        (function () {
          var fi = el('input', { type: 'file', accept: 'application/json', style: { display: 'none' } });
          fi.addEventListener('change', function () {
            var file = fi.files && fi.files[0];
            fi.value = '';
            if (!file) return;
            file.text().then(function (txt) {
              var parsed = JSON.parse(txt);
              return apiFetch('preset', { method: 'POST', body: JSON.stringify(parsed) });
            }).then(function (res) {
              STATE.live = res.live || STATE.live;
              STATE.rotation = res.rotation || STATE.rotation;
              applyLiveVisualVars();
              STATE.stageStatus = '预设快照已导入并生效';
              renderDrawer();
            }).catch(function (err) {
              STATE.stageStatus = '导入预设失败：' + err.message;
              renderDrawerStatus();
            });
          });
          return el('label', { className: 'btn', text: '导入预设' }, [fi]);
        })(),
      ]),
    ]));

    body.appendChild(el('div', { className: 'card' }, [
      el('div', { className: 'card-h' }, [el('span', { text: '清理与卸载' })]),
      el('div', { className: 'muted', text: '不会修改 app.asar 或快捷方式；卸载后页面立刻 100% 恢复原生外观。' }),
      el('div', { className: 'row' }, [
        el('button', {
          className: 'btn' + (live.autoStartWithMcp !== false ? ' active' : ''),
          text: '随插件自动启停：' + (live.autoStartWithMcp !== false ? '开' : '关'),
          title: '启用插件时随 Antigravity 自动启动与退出 Live 层',
          onClick: function () { patchLive({ autoStartWithMcp: live.autoStartWithMcp === false }); },
        }),
        el('button', { className: 'btn', text: '清除当前壁纸', onClick: function () { selectWallpaper(null); } }),
        el('button', {
          className: 'btn danger',
          text: '彻底卸载并恢复原生界面',
          onClick: function () {
            apiFetch('teardown', { method: 'POST', body: '{}' }).catch(function () {});
            if (typeof window.__agyWeTeardown === 'function') window.__agyWeTeardown();
          },
        }),
      ]),
    ]));
  }

  drawerEl.appendChild(body);

  footStatusNode = el('span', { text: STATE.stageStatus });
  drawerEl.appendChild(el('div', { className: 'd-foot' }, [
    footStatusNode,
    el('span', { text: 'v' + VERSION }),
  ]));
  renderDrawerStatus();
}

// --- 4. Teardown (Zero Residual Traces) ---
window.__agyWeTeardown = function () {
  STATE.mounted = false;
  clearAllLayers();
  for (var i = 0; i < cleanups.length; i += 1) {
    try { cleanups[i](); } catch (_) {}
  }
  cleanups.length = 0;
  try { stageEl.remove(); } catch (_) {}
  try { styleEl.remove(); } catch (_) {}
  try { uiHost.remove(); } catch (_) {}
  document.documentElement.removeAttribute('data-agy-we');
  document.documentElement.removeAttribute('data-agy-we-peek');
  document.documentElement.removeAttribute('data-agy-we-theme');
  document.documentElement.removeAttribute('data-agy-we-clarity');
  document.documentElement.removeAttribute('data-agy-we-resp-glass');
  document.documentElement.removeAttribute('data-agy-we-contrast');
  document.documentElement.removeAttribute('data-agy-we-sb-scrolled');
  document.documentElement.removeAttribute('data-agy-we-hole');
  var rs = document.documentElement.style;
  rs.removeProperty('--agy-we-veil-alpha');
  rs.removeProperty('--agy-we-sidebar-delta');
  rs.removeProperty('--agy-we-sidebar-alpha');
  rs.removeProperty('--agy-we-content-alpha');
  rs.removeProperty('--agy-we-card-alpha');
  rs.removeProperty('--agy-we-glass-blur');
  rs.removeProperty('--agy-we-resp-alpha');
  rs.removeProperty('--agy-we-media-opacity');
  rs.removeProperty('--agy-we-media-filter');
  rs.removeProperty('--agy-we-focal-y');
  delete window.__agyWeTeardown;
  delete window.__agyWeState;
};

// --- 5. Initial Hydration + Background Rotation Sync ---
function hydrateFromDaemon() {
  return apiFetch('state').then(function (data) {
    if (!STATE.mounted) return;
    STATE.live = data.live || STATE.live;
    STATE.desktop = data.desktop || STATE.desktop;
    STATE.rotation = data.rotation || STATE.rotation;
    STATE.counts = data.counts || STATE.counts;
    if (data.sceneLiveFailures) STATE.sceneLiveFailures = data.sceneLiveFailures;
    var nextItem = data.activeItem || null;
    var changed = (nextItem && nextItem.token) !== (STATE.activeItem && STATE.activeItem.token);
    STATE.activeItem = nextItem;
    STATE.hasLiveFrame = Boolean(data.hasLiveFrame);
    if (changed) {
      STATE.propsSchema = data.properties || {};
      STATE.propOverrides = data.overrides || {};
      STATE.webStorage = data.webStorage || {};
      mountWallpaper(nextItem, false);
    } else {
      applyLiveVisualVars();
    }
    renderFloatingPill();
  }).catch(function () {});
}

renderFloatingPill();
hydrateFromDaemon();
var syncPoll = setInterval(function () {
  if (!document.hidden && STATE.mounted) hydrateFromDaemon();
}, 15000);
cleanups.push(function () { clearInterval(syncPoll); });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootAgyWallpaperEngine, { once: true });
} else {
  bootAgyWallpaperEngine();
}
