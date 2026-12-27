import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WallpaperInventory } from '../server/inventory.mjs';
import { readActiveDaemonInfo, RotationManager } from '../server/rotation.mjs';
import { PluginStore } from '../server/store.mjs';

function makeTempLib(tmp) {
  const wsDir = path.join(tmp, 'steamapps', 'workshop', 'content', '431960');
  for (const id of ['1001', '1002', '1003']) {
    const d = path.join(wsDir, id);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'project.json'), JSON.stringify({
      title: `WP ${id}`,
      type: 'picture',
      file: 'bg.png',
      preview: 'bg.png',
    }));
    fs.writeFileSync(path.join(d, 'bg.png'), Buffer.from('fake-png'));
  }
  const inv = new WallpaperInventory({ steamRoots: [tmp] });
  inv.scan({});
  return inv;
}

test('RotationManager keeps live.activeToken, activeWallpaper.token, and rotation.currentIndex synchronized', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-we-rot-'));
  try {
    const inv = makeTempLib(tmp);
    const tokens = inv.list({}, {}).items.map((i) => i.token);
    const dataDir = path.join(tmp, 'data');
    const pluginRoot = path.join(tmp, 'plugin');
    fs.mkdirSync(path.join(pluginRoot, 'themes'), { recursive: true });

    const store = new PluginStore(dataDir);
    store.save({
      rotation: { enabled: true, intervalMinutes: 10, shuffle: false, playlist: tokens, currentIndex: 0 },
      live: { activeToken: tokens[0], enabled: true },
    });

    const mgr = new RotationManager({ pluginRoot, store, inventory: inv, dataDir, mode: 'daemon' });
    const r1 = await mgr.rotateNext();
    assert.equal(r1.rotated, true);
    assert.equal(r1.token, tokens[1]);

    const s1 = store.get();
    assert.equal(s1.rotation.currentIndex, 1);
    assert.equal(s1.live.activeToken, tokens[1]);
    assert.equal(s1.activeWallpaper.token, tokens[1]);

    // Shuffle never repeats same index when playlist length >= 2
    store.save({ rotation: { shuffle: true } });
    let prev = s1.rotation.currentIndex;
    for (let i = 0; i < 15; i += 1) {
      const r = await mgr.rotateNext();
      assert.equal(r.rotated, true);
      assert.notEqual(r.nextIndex, prev);
      assert.equal(store.get().live.activeToken, r.token);
      assert.equal(store.get().activeWallpaper.token, r.token);
      prev = r.nextIndex;
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('readActiveDaemonInfo detects alive daemon and skips duplicate MCP rotation timer', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-we-rot-d-'));
  try {
    const inv = makeTempLib(tmp);
    const tokens = inv.list({}, {}).items.map((i) => i.token);
    const dataDir = path.join(tmp, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'daemon.json'), JSON.stringify({
      pid: process.pid,
      mediaOrigin: 'http://127.0.0.1:12345',
      sessionToken: 's',
      controlToken: 'c',
    }));

    const info = readActiveDaemonInfo(dataDir);
    assert.equal(info.pid, process.pid);

    const store = new PluginStore(dataDir);
    store.save({ rotation: { enabled: true, intervalMinutes: 5, playlist: tokens } });
    const mcpMgr = new RotationManager({ pluginRoot: null, store, inventory: inv, dataDir, mode: 'mcp' });
    mcpMgr.start();
    assert.equal(mcpMgr.timer, null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
