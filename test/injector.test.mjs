import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { startLiveDaemon } from '../daemon/index.mjs';
import { isEligibleAntigravityPage, readPortFromFile } from '../injector/cdp.mjs';
import { buildInjectedClientScript } from '../injector/client-layer.mjs';
import { TEARDOWN_EXPR } from '../injector/host-probe.mjs';
import { SCENE_LIVE_RENDERER_JS } from '../server/scene-live-assets.mjs';

test('injected client script, teardown expression, and scene-live renderer have valid JS syntax', () => {
  const clientJs = buildInjectedClientScript({ apiBase: 'http://127.0.0.1:12345/abcdef', controlToken: 'ctrl-secret-123' });
  assert.doesNotThrow(() => new vm.Script(clientJs, { filename: 'client-runtime.js' }));
  assert.doesNotThrow(() => new vm.Script(TEARDOWN_EXPR, { filename: 'teardown.js' }));
  assert.doesNotThrow(() => new vm.Script(SCENE_LIVE_RENDERER_JS, { filename: 'scene-live-renderer.js' }));

  // Verify scene-live renderer sizing, quality, diag isolation, capture, and cleanup hooks
  assert.ok(SCENE_LIVE_RENDERER_JS.includes('ResizeObserver'));
  assert.ok(SCENE_LIVE_RENDERER_JS.includes('waitForViewport'));
  assert.ok(SCENE_LIVE_RENDERER_JS.includes('pagehide'));
  assert.ok(SCENE_LIVE_RENDERER_JS.includes('videoTexScale'));
  assert.ok(SCENE_LIVE_RENDERER_JS.includes('antiAliasing'));
  assert.ok(SCENE_LIVE_RENDERER_JS.includes('autoQuality'));
  assert.ok(SCENE_LIVE_RENDERER_JS.includes('applyInitialPropsForGen'));
  assert.ok(SCENE_LIVE_RENDERER_JS.includes('../diag'));
  assert.ok(!SCENE_LIVE_RENDERER_JS.includes('../api/diag'));
  assert.ok(SCENE_LIVE_RENDERER_JS.includes('we:captured'));

  // Verify client runtime dual-layer transition, control header, and P2 capabilities
  assert.ok(clientJs.includes('X-AGY-WE-Control'));
  assert.ok(clientJs.includes('agy-we-layer--incoming'));
  assert.ok(clientJs.includes('commitPendingLayer'));
  assert.ok(clientJs.includes('destroyLayer'));
  assert.ok(clientJs.includes('__agyWeWeb'));
  assert.ok(clientJs.includes('computeSceneFirstFrameTimeoutMs'));
  assert.ok(clientJs.includes('stallHealed'));
  assert.ok(clientJs.includes('batterySaver'));
  assert.ok(clientJs.includes('autoCaptureCover'));
  assert.ok(clientJs.includes('data-agy-we-sb-scrolled'));
  assert.ok(!clientJs.includes('position: relative !important;\n  top: auto !important;'));
  assert.ok(clientJs.includes('data-has-browser-hole'));
  assert.ok(clientJs.includes('data-agy-we-hole'));
  assert.ok(clientJs.includes('table thead th'));
  assert.ok(clientJs.includes('div.pointer-events-none[class*="top-0"]'));
  assert.ok(clientJs.includes('data-agy-we-clarity="stroke"'));
  assert.ok(clientJs.includes('paint-order: stroke fill'));
  assert.ok(clientJs.includes('-webkit-text-stroke'));
  assert.ok(clientJs.includes(':not(pre) > code'));
  assert.ok(clientJs.includes('color: #020617 !important;'));
  assert.ok(!clientJs.includes('font-weight: 600 !important;'));
});

test('isEligibleAntigravityPage filters host pages accurately', () => {
  assert.equal(isEligibleAntigravityPage({
    type: 'page',
    title: 'Test - Antigravity',
    url: 'http://127.0.0.1:60874/c/abc?project=1',
    webSocketDebuggerUrl: 'ws://127.0.0.1:60872/devtools/page/1',
  }), true);

  assert.equal(isEligibleAntigravityPage({
    type: 'iframe',
    title: 'blob',
    url: 'http://127.0.0.1:60874/',
    webSocketDebuggerUrl: 'ws://127.0.0.1:60872/devtools/page/2',
  }), false);

  assert.equal(isEligibleAntigravityPage({
    type: 'page',
    title: 'data',
    url: 'data:text/html,<html></html>',
    webSocketDebuggerUrl: 'ws://127.0.0.1:60872/devtools/page/3',
  }), false);

  assert.equal(isEligibleAntigravityPage({
    type: 'page',
    title: 'DevTools',
    url: 'devtools://devtools/bundled/inspector.html',
    webSocketDebuggerUrl: 'ws://127.0.0.1:60872/devtools/page/4',
  }), false);

  assert.equal(isEligibleAntigravityPage({
    type: 'page',
    title: 'viewer',
    url: 'http://127.0.0.1:60874/viewer/foo',
    webSocketDebuggerUrl: 'ws://127.0.0.1:60872/devtools/page/5',
  }), false);
});

test('readPortFromFile parses valid DevToolsActivePort and rejects invalid files', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-we-port-'));
  try {
    const p1 = path.join(tmp, 'DevToolsActivePort');
    fs.writeFileSync(p1, '60872\n/devtools/browser/abc\n');
    assert.equal(readPortFromFile(p1), 60872);

    const p2 = path.join(tmp, 'bad');
    fs.writeFileSync(p2, 'notaport\n');
    assert.equal(readPortFromFile(p2), null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('startLiveDaemon serves scene-live assets and control REST API end-to-end', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-we-daemon-'));
  const steamRoot = path.join(tmp, 'steam');
  const wsItem = path.join(steamRoot, 'steamapps', 'workshop', 'content', '431960', '55555');
  fs.mkdirSync(wsItem, { recursive: true });
  fs.writeFileSync(path.join(wsItem, 'project.json'), JSON.stringify({
    title: 'Test Scene',
    type: 'scene',
    file: 'scene.json',
    preview: 'preview.jpg',
    general: { properties: { speed: { type: 'slider', text: 'Speed', value: 1, min: 0, max: 2 } } },
  }));
  fs.writeFileSync(path.join(wsItem, 'scene.pkg'), 'PKGV0010');
  fs.writeFileSync(path.join(wsItem, 'preview.jpg'), 'fake');

  const dataDir = path.join(tmp, 'data');
  const daemon = await startLiveDaemon({
    dataDir,
    noCdp: true,
    inventoryOptions: { steamRoots: [steamRoot] },
  });

  try {
    const authHeaders = {
      'Content-Type': 'application/json',
      'X-AGY-WE-Control': daemon.controlToken,
    };

    // Unauthenticated control API must return 403
    assert.equal((await fetch(`${daemon.apiBase}/api/state`)).status, 403);
    assert.equal((await fetch(`${daemon.apiBase}/api/select`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: null }),
    })).status, 403);

    // scene-live routes must NOT contain controlToken
    const htmlRes = await fetch(`${daemon.apiBase}/scene-live/index.html`);
    assert.equal(htmlRes.status, 200);
    const htmlText = await htmlRes.text();
    assert.ok(htmlText.includes('webwallgl.global.min.js'));
    assert.ok(!htmlText.includes(daemon.controlToken));

    const jsRes = await fetch(`${daemon.apiBase}/scene-live/renderer.js`);
    assert.equal(jsRes.status, 200);
    const jsText = await jsRes.text();
    assert.doesNotThrow(() => new vm.Script(jsText));
    assert.ok(!jsText.includes(daemon.controlToken));

    // Non-control /diag works without controlToken
    const diagRes = await fetch(`${daemon.apiBase}/diag`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ level: 'info', message: 'test ping' }),
    });
    assert.equal(diagRes.status, 200);

    // state defaults
    const st = await (await fetch(`${daemon.apiBase}/api/state`, { headers: authHeaders })).json();
    assert.equal(st.live.fit, 'cover');
    assert.equal(st.live.focalY, 0.5);
    assert.equal(st.live.renderQuality, 'native');
    assert.equal(st.live.antiAliasing, 'off');
    assert.equal(st.live.textClarity, 'halo');
    assert.equal(st.live.responseGlass, true);
    assert.equal(st.live.textContrast, true);
    assert.equal(st.live.batterySaver, true);
    assert.equal(st.live.autoCaptureCover, true);

    // wallpapers list
    const wp = await (await fetch(`${daemon.apiBase}/api/wallpapers`, { headers: authHeaders })).json();
    assert.equal(wp.total, 1);
    const token = wp.items[0].token;

    // select wallpaper
    const sel = await (await fetch(`${daemon.apiBase}/api/select`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ token }),
    })).json();
    assert.equal(sel.activeItem.token, token);
    assert.ok(sel.properties.speed);

    // update live settings
    const upd = await (await fetch(`${daemon.apiBase}/api/live`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ fit: 'cover', sidebarDelta: 0.12, textClarity: 'stroke' }),
    })).json();
    assert.equal(upd.live.fit, 'cover');
    assert.equal(upd.live.sidebarDelta, 0.12);
    assert.equal(upd.live.textClarity, 'stroke');

    // web-storage API
    const wsSet = await (await fetch(`${daemon.apiBase}/api/web-storage/${token}`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ op: 'set', key: 'theme', value: 'neon' }),
    })).json();
    assert.equal(wsSet.data.theme, 'neon');
    const wsGet = await (await fetch(`${daemon.apiBase}/api/web-storage/${token}`, { headers: authHeaders })).json();
    assert.equal(wsGet.data.theme, 'neon');

    // capture-frame API (save + fallback tier + clear)
    const tinyPngDataUrl = 'data:image/png;base64,' + Buffer.from('tiny-png').toString('base64');
    const capRes = await (await fetch(`${daemon.apiBase}/api/capture-frame`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ token, dataUrl: tinyPngDataUrl }),
    })).json();
    assert.equal(capRes.ok, true);
    assert.equal(capRes.hasLiveFrame, true);
    const gpuRes = await fetch(`${daemon.apiBase}/media/${token}?fallback=gpu`);
    assert.equal(gpuRes.status, 200);
    await fetch(`${daemon.apiBase}/api/capture-frame`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ token, clear: true }),
    });
    assert.equal((await fetch(`${daemon.apiBase}/media/${token}?fallback=gpu`)).status, 404);

    // preset export/import API
    const snap = await (await fetch(`${daemon.apiBase}/api/preset`, { headers: authHeaders })).json();
    assert.equal(snap.schemaVersion, 1);
    assert.equal('activeToken' in snap.live, false);
    snap.live.veilAlpha = 0.25;
    const imp = await (await fetch(`${daemon.apiBase}/api/preset`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify(snap),
    })).json();
    assert.equal(imp.live.veilAlpha, 0.25);

    // rotation playlist add
    const rot = await (await fetch(`${daemon.apiBase}/api/rotation`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ action: 'add', token }),
    })).json();
    assert.deepEqual(rot.rotation.playlist, [token]);

    // scene-failure record & clear API
    const f1 = await (await fetch(`${daemon.apiBase}/api/scene-failure`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ token, reason: '上下文丢失' }),
    })).json();
    assert.equal(f1.sceneLiveFailures[token].reason, '上下文丢失');

    const f2 = await (await fetch(`${daemon.apiBase}/api/scene-failure`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ token, clear: true }),
    })).json();
    assert.equal(f2.sceneLiveFailures[token], undefined);

    // fallback-mp4 falls back to embedded .tex JPEG (kind: 'image')
    const texHdr = Buffer.from('TEXV0005\x00TEXI0001\x00' + 'x'.repeat(32), 'binary');
    const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(5000, 0x55), Buffer.from([0xff, 0xd9])]);
    const nameBuf = Buffer.from('materials/bg.tex', 'utf8');
    const verBuf = Buffer.from('PKGV0010', 'ascii');
    const payload = Buffer.concat([texHdr, jpg]);
    const verLen = Buffer.alloc(4); verLen.writeInt32LE(verBuf.length, 0);
    const cnt = Buffer.alloc(4); cnt.writeInt32LE(1, 0);
    const nLen = Buffer.alloc(4); nLen.writeInt32LE(nameBuf.length, 0);
    const offLen = Buffer.alloc(8); offLen.writeUInt32LE(0, 0); offLen.writeUInt32LE(payload.length, 4);
    fs.writeFileSync(path.join(wsItem, 'scene.pkg'), Buffer.concat([verLen, verBuf, cnt, nLen, nameBuf, offLen, payload]));

    const fb = await (await fetch(`${daemon.apiBase}/api/fallback-mp4`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ token }),
    })).json();
    assert.equal(fb.found, true);
    assert.equal(fb.kind, 'image');
    assert.ok(fb.url.includes('?fallback=tex'));
    const imgRes = await fetch(fb.url);
    assert.equal(imgRes.status, 200);
    const imgBytes = Buffer.from(await imgRes.arrayBuffer());
    assert.deepEqual(imgBytes, jpg);
  } finally {
    await daemon.close(false);
    assert.equal(fs.existsSync(path.join(dataDir, 'daemon.json')), false);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('SCENE_LIVE_RENDERER_JS replays initial props after inst.load completes on boot and we:load', async () => {
  const events = [];
  const listeners = new Map();
  const deferreds = [];

  const mockInst = {
    info: { width: 1920, height: 1080, layerCount: 1 },
    canvas: { width: 1920, height: 1080 },
    stats: { fps: 60, running: true, firstFrameMs: 12 },
    on() {},
    setFit() {},
    setFps() {},
    setVolume() {},
    pause() {},
    resume() {},
    pushPointer() {},
    pointerLeave() {},
    destroy() {},
    setProperties(props) {
      events.push(`setProperties:${JSON.stringify(props)}`);
    },
    load() {
      events.push('load:start');
      return new Promise((resolve) => {
        deferreds.push(() => {
          events.push('load:done');
          resolve();
        });
      });
    },
  };

  const windowObj = {
    innerWidth: 1920,
    innerHeight: 1080,
    parent: { postMessage() {} },
    WebWallGL: {
      httpSource: (u) => ({ url: u }),
      createScene: () => mockInst,
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener() {},
  };
  windowObj.parent = { postMessage() {} };

  const initialProps = { lsx: -0.24, newproperty1: false };
  const context = vm.createContext({
    window: windowObj,
    document: {
      getElementById: () => ({ clientWidth: 1920, clientHeight: 1080, querySelector: () => null }),
    },
    location: { search: `?token=tok1&props=${encodeURIComponent(JSON.stringify(initialProps))}` },
    URLSearchParams,
    Object,
    JSON,
    String,
    Number,
    Boolean,
    Error,
    encodeURIComponent,
    Math,
    Date,
    Promise,
    requestAnimationFrame: (cb) => cb(),
    cancelAnimationFrame: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
  });

  vm.runInContext(SCENE_LIVE_RENDERER_JS, context, { filename: 'scene-live-renderer.js' });
  assert.equal(deferreds.length, 1);
  assert.deepEqual(events, ['load:start']);

  deferreds.shift()();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(events, ['load:start', 'load:done', `setProperties:${JSON.stringify(initialProps)}`]);

  events.length = 0;
  for (const fn of listeners.get('message') || []) {
    fn({ data: { type: 'we:load', token: 'tok2', properties: { speed: 1.5 } } });
  }
  assert.equal(deferreds.length, 1);
  assert.deepEqual(events, ['load:start']);

  deferreds.shift()();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(events, ['load:start', 'load:done', 'setProperties:{"speed":1.5}']);
});
