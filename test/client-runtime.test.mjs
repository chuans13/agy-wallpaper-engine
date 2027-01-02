import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { buildInjectedClientScript } from '../injector/client-layer.mjs';

function createStubDom() {
  const attrs = new Map();
  const styles = new Map();
  const allElements = [];

  class StubClassList {
    constructor(el) { this.el = el; this._set = new Set(); }
    add(...cls) { cls.forEach((c) => this._set.add(c)); this._sync(); }
    remove(...cls) { cls.forEach((c) => this._set.delete(c)); this._sync(); }
    contains(c) { return this._set.has(c); }
    toggle(c, force) {
      const next = force !== undefined ? Boolean(force) : !this._set.has(c);
      if (next) this._set.add(c); else this._set.delete(c);
      this._sync();
      return next;
    }
    _sync() { this.el._className = [...this._set].join(' '); }
  }

  class StubElement {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.id = '';
      this._className = '';
      this.classList = new StubClassList(this);
      this.style = {
        setProperty(k, v) { styles.set(k, String(v)); },
        removeProperty(k) { styles.delete(k); },
        cssText: '',
      };
      this.attrs = new Map();
      this.listeners = new Map();
      this.posted = [];
      this.src = '';
      this.contentWindow = {
        postMessage: (payload) => { this.posted.push(payload); },
      };
      this.offsetWidth = 100;
      this.shadowRoot = null;
      allElements.push(this);
    }
    get className() { return this._className; }
    set className(v) {
      this._className = String(v || '');
      this.classList._set = new Set(this._className.split(/\s+/).filter(Boolean));
    }
    setAttribute(k, v) {
      this.attrs.set(k, String(v));
      if (k === 'id') this.id = String(v);
      if (k === 'src') this.src = String(v);
      if (this === docEl) attrs.set(k, String(v));
    }
    getAttribute(k) { return this.attrs.get(k) ?? null; }
    removeAttribute(k) {
      this.attrs.delete(k);
      if (k === 'src') this.src = '';
      if (this === docEl) attrs.delete(k);
    }
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    insertBefore(child, ref) {
      child.parentNode = this;
      const idx = this.children.indexOf(ref);
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      return child;
    }
    remove() {
      this.removed = true;
      if (this.parentNode) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      }
    }
    addEventListener(ev, fn) {
      if (!this.listeners.has(ev)) this.listeners.set(ev, []);
      this.listeners.get(ev).push(fn);
    }
    removeEventListener(ev, fn) {
      const list = this.listeners.get(ev) || [];
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
    attachShadow() {
      this.shadowRoot = new StubElement('shadow-root');
      return this.shadowRoot;
    }
    querySelectorAll() { return []; }
    getBoundingClientRect() { return { left: 0, top: 0, width: 1280, height: 720 }; }
    pause() {}
    load() {}
    play() { return Promise.resolve(); }
  }

  const docEl = new StubElement('html');
  const head = new StubElement('head');
  const body = new StubElement('body');
  docEl.appendChild(head);
  docEl.appendChild(body);

  const winListeners = new Map();
  const docListeners = new Map();
  const timers = new Set();
  const intervals = new Set();

  const windowObj = {
    innerWidth: 1280,
    innerHeight: 720,
    document: null,
    addEventListener(ev, fn) {
      if (!winListeners.has(ev)) winListeners.set(ev, []);
      winListeners.get(ev).push(fn);
    },
    removeEventListener(ev, fn) {
      const list = winListeners.get(ev) || [];
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchMessage(source, data) {
      for (const fn of [...(winListeners.get('message') || [])]) {
        fn({ source, data });
      }
    },
  };
  windowObj.top = windowObj;
  windowObj.window = windowObj;

  const documentObj = {
    readyState: 'complete',
    hidden: false,
    documentElement: docEl,
    head,
    body,
    hasFocus: () => true,
    createElement: (tag) => new StubElement(tag),
    addEventListener(ev, fn) {
      if (!docListeners.has(ev)) docListeners.set(ev, []);
      docListeners.get(ev).push(fn);
    },
    removeEventListener(ev, fn) {
      const list = docListeners.get(ev) || [];
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
  };
  windowObj.document = documentObj;

  const findElements = (predicate, root = docEl) => {
    const out = [];
    if (predicate(root)) out.push(root);
    for (const c of root.children) out.push(...findElements(predicate, c));
    return out;
  };

  return {
    windowObj,
    documentObj,
    docEl,
    head,
    body,
    attrs,
    styles,
    timers,
    intervals,
    findElements,
    allElements,
  };
}

async function flushMicrotasks(times = 6) {
  for (let i = 0; i < times; i += 1) {
    await new Promise((r) => setImmediate(r));
  }
}

test('client-runtime hydrates with control header, falls back on scene error, handshakes web wallpaper, disables cleanly, and tears down with zero traces', async () => {
  const dom = createStubDom();
  const apiBase = 'http://127.0.0.1:54321/session-abc';
  const controlToken = 'secret-control-token-xyz';
  const calls = [];

  const sceneItem = {
    token: 'scene_tok_1',
    title: 'Scene 1',
    type: 'scene',
    sceneEntryType: 'pkg',
    pkgBytes: 15 * 1024 * 1024,
    hasPreview: true,
  };
  const webItem = {
    token: 'web_tok_1',
    title: 'Web 1',
    type: 'web',
    entryFile: 'index.html',
    hasPreview: true,
  };

  let stateResponse = {
    live: {
      enabled: true,
      activeToken: sceneItem.token,
      fit: 'cover',
      focalY: 0.5,
      fps: 30,
      volume: 0,
      renderQuality: 'native',
      antiAliasing: 'off',
      textClarity: 'halo',
      responseGlass: true,
      textContrast: true,
      batterySaver: true,
      autoCaptureCover: true,
    },
    activeItem: sceneItem,
    properties: {},
    overrides: { lsx: -0.24, newproperty1: false },
    webStorage: {},
    hasLiveFrame: false,
    rotation: { enabled: false, playlist: [] },
    sceneLiveFailures: {},
  };

  const mockFetch = async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
    const u = String(url);
    if (u.endsWith('/api/state')) {
      return { ok: true, json: async () => stateResponse, text: async () => '' };
    }
    if (u.endsWith('/api/fallback-mp4')) {
      return {
        ok: true,
        json: async () => ({ found: true, kind: 'image', source: 'embedded-tex', url: `${apiBase}/media/scene_tok_1?fallback=tex` }),
        text: async () => '',
      };
    }
    if (u.endsWith('/api/scene-failure')) {
      return { ok: true, json: async () => ({ sceneLiveFailures: { scene_tok_1: { reason: 'ContextLost' } } }), text: async () => '' };
    }
    if (u.includes('/api/web-storage/')) {
      return { ok: true, json: async () => ({ ok: true, data: { saved: '1' } }), text: async () => '' };
    }
    return { ok: true, json: async () => ({ ok: true }), text: async () => '' };
  };

  const context = vm.createContext({
    window: dom.windowObj,
    document: dom.documentObj,
    navigator: {},
    location: { href: 'http://127.0.0.1:60000/' },
    URL,
    URLSearchParams,
    console,
    Date,
    Math,
    Object,
    Array,
    Set,
    Map,
    Promise,
    JSON,
    String,
    Number,
    Boolean,
    Error,
    encodeURIComponent,
    decodeURIComponent,
    encodeURI,
    performance: { now: () => Date.now() },
    fetch: mockFetch,
    MutationObserver: class { observe() {} disconnect() {} },
    setTimeout: (fn) => { const id = { fn }; dom.timers.add(id); return id; },
    clearTimeout: (id) => { dom.timers.delete(id); },
    setInterval: (fn) => { const id = { fn }; dom.intervals.add(id); return id; },
    clearInterval: (id) => { dom.intervals.delete(id); },
  });

  const script = buildInjectedClientScript({ apiBase, controlToken });
  vm.runInContext(script, context, { filename: 'client-runtime.js' });
  await flushMicrotasks();

  // 1. State hydration sends X-AGY-WE-Control and never exposes token on __agyWeState
  const stateCall = calls.find((c) => c.url.endsWith('/api/state'));
  assert.ok(stateCall);
  assert.equal(stateCall.opts.headers['X-AGY-WE-Control'], controlToken);
  assert.equal('controlToken' in dom.windowObj.__agyWeState, false);

  // 2. Scene iframe mounted WITHOUT controlToken in URL; hard GPU error triggers fallback chain
  let iframes = dom.findElements((el) => el.tagName === 'IFRAME');
  assert.equal(iframes.length, 1);
  assert.ok(iframes[0].src.includes('/scene-live/index.html'));
  assert.ok(decodeURIComponent(iframes[0].src).includes('"lsx":-0.24'));
  assert.ok(!iframes[0].src.includes(controlToken));

  dom.windowObj.dispatchMessage(iframes[0].contentWindow, {
    __agyWeScene: 1,
    type: 'we:ready',
    width: 1920,
    height: 1080,
  });
  await flushMicrotasks();
  assert.ok(iframes[0].posted.some((m) => m.type === 'we:props' && m.properties.lsx === -0.24 && m.properties.newproperty1 === false));

  dom.windowObj.dispatchMessage(iframes[0].contentWindow, {
    __agyWeScene: 1,
    type: 'we:error',
    message: 'WebGL ContextLost',
  });
  await flushMicrotasks();

  const fbCall = calls.find((c) => c.url.endsWith('/api/fallback-mp4'));
  assert.ok(fbCall);
  assert.equal(fbCall.opts.headers['X-AGY-WE-Control'], controlToken);
  const imgs = dom.findElements((el) => el.tagName === 'IMG' && String(el.src).includes('?fallback=tex'));
  assert.equal(imgs.length, 1);

  // 3. Switch to Web wallpaper -> handshake sends storage init, properties, general, and forwards storage set
  stateResponse = {
    ...stateResponse,
    activeItem: webItem,
    live: { ...stateResponse.live, activeToken: webItem.token, enabled: true },
    properties: { speed: { key: 'speed', value: 1 } },
    overrides: { speed: 2 },
    webStorage: { lang: 'zh' },
  };
  for (const iv of [...dom.intervals]) iv.fn();
  await flushMicrotasks();

  iframes = dom.findElements((el) => el.tagName === 'IFRAME');
  const webIframe = iframes.find((f) => String(f.src).includes('/web-files/'));
  assert.ok(webIframe);
  assert.ok(!webIframe.src.includes(controlToken));

  dom.windowObj.dispatchMessage(webIframe.contentWindow, { __agyWeWeb: 1, type: 'we:ready' });
  await flushMicrotasks();
  assert.ok(webIframe.posted.some((m) => m.type === 'we:storage:init' && m.data.lang === 'zh'));
  assert.ok(webIframe.posted.some((m) => m.type === 'we:properties' && m.properties.speed.value === 2));
  assert.ok(webIframe.posted.some((m) => m.type === 'we:general' && m.settings.fps === 30));

  dom.windowObj.dispatchMessage(webIframe.contentWindow, { __agyWeWeb: 1, type: 'we:storage:set', key: 'score', value: '42' });
  await flushMicrotasks();
  const wsCall = calls.find((c) => c.url.includes('/api/web-storage/web_tok_1'));
  assert.ok(wsCall);
  assert.equal(wsCall.opts.headers['X-AGY-WE-Control'], controlToken);

  // 4. live.enabled = false truly destroys active layers
  stateResponse = { ...stateResponse, live: { ...stateResponse.live, enabled: false } };
  for (const iv of [...dom.intervals]) iv.fn();
  await flushMicrotasks();
  assert.equal(dom.findElements((el) => el.tagName === 'IFRAME').length, 0);

  // 5. Teardown removes injected elements, attributes, CSS variables, and globals
  assert.equal(typeof dom.windowObj.__agyWeTeardown, 'function');
  dom.windowObj.__agyWeTeardown();
  assert.equal(dom.windowObj.__agyWeTeardown, undefined);
  assert.equal(dom.windowObj.__agyWeState, undefined);
  assert.equal(dom.head.children.length, 0);
  assert.equal(dom.body.children.length, 0);
  assert.equal(dom.attrs.size, 0);
  assert.equal(dom.styles.size, 0);
});
