import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  discoverSteamRoots,
  discoverWallpaperEngineLocations,
  parseVdfLibraryPaths,
  parseWeConfigSelectedWallpapers,
} from '../server/discovery.mjs';
import { WallpaperInventory } from '../server/inventory.mjs';

test('parseVdfLibraryPaths extracts escaped Windows and POSIX paths', () => {
  const vdf = `
"libraryfolders"
{
  "0"
  {
    "path"    "C:\\\\Program Files (x86)\\\\Steam"
  }
  "1"
  {
    "path"    "D:\\\\Game\\\\Steam"
  }
}`;
  const paths = parseVdfLibraryPaths(vdf);
  assert.equal(paths.length, 2);
  assert.ok(paths.some((p) => p.includes('Program Files (x86)')));
  assert.ok(paths.some((p) => p.includes('Steam')));
});

test('parseWeConfigSelectedWallpapers handles multi-monitor configs', () => {
  const cfg = {
    alice: {
      general: {
        wallpaperconfig: {
          selectedwallpapers: {
            Monitor1: { file: 'D:/Steam/workshop/content/431960/222/scene.pkg' },
            Monitor0: { file: 'D:/Steam/workshop/content/431960/111/video.mp4' },
          },
        },
      },
    },
  };
  const parsed = parseWeConfigSelectedWallpapers(cfg);
  assert.equal(parsed.userKey, 'alice');
  assert.equal(parsed.monitors.length, 2);
  assert.equal(parsed.monitors[0].monitor, 'Monitor0');
  assert.equal(parsed.monitors[1].monitor, 'Monitor1');
});

test('discoverSteamRoots and WallpaperInventory scan scene.pkg over loose scene.json and block traversal', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-we-disc-'));
  try {
    const weDir = path.join(tmp, 'steamapps', 'common', 'wallpaper_engine');
    const wsDir = path.join(tmp, 'steamapps', 'workshop', 'content', '431960');
    const sceneItem = path.join(wsDir, '1001');
    const looseItem = path.join(wsDir, '1002');
    const appItem = path.join(wsDir, '1003');
    const outsideFile = path.join(tmp, 'secret.txt');

    fs.mkdirSync(weDir, { recursive: true });
    fs.mkdirSync(sceneItem, { recursive: true });
    fs.mkdirSync(looseItem, { recursive: true });
    fs.mkdirSync(appItem, { recursive: true });
    fs.writeFileSync(outsideFile, 'secret');

    fs.writeFileSync(
      path.join(weDir, 'config.json'),
      JSON.stringify({
        tester: {
          general: {
            wallpaperconfig: {
              selectedwallpapers: {
                Monitor0: { file: path.join(sceneItem, 'scene.pkg') },
              },
            },
          },
        },
      }),
    );

    // Packaged scene whose project.json claims scene.json
    fs.writeFileSync(
      path.join(sceneItem, 'project.json'),
      JSON.stringify({ title: 'Packaged Scene', type: 'scene', file: 'scene.json', preview: 'preview.jpg', schemecolor: '0.2 0.6 0.9' }),
    );
    fs.writeFileSync(path.join(sceneItem, 'scene.pkg'), 'PKGV0010');
    fs.writeFileSync(path.join(sceneItem, 'preview.jpg'), 'fakejpg');

    // Loose scene
    fs.writeFileSync(
      path.join(looseItem, 'project.json'),
      JSON.stringify({ title: 'Loose Scene', type: 'scene', file: 'scene.json' }),
    );
    fs.writeFileSync(path.join(looseItem, 'scene.json'), '{}');

    // Application type must be excluded
    fs.writeFileSync(
      path.join(appItem, 'project.json'),
      JSON.stringify({ title: 'Excluded App', type: 'application', file: 'app.exe' }),
    );

    const roots = discoverSteamRoots({ env: { AGY_WE_STEAM_ROOT: tmp }, readRegistrySteamPath: () => null });
    assert.ok(roots.includes(path.normalize(tmp)));
    const locs = discoverWallpaperEngineLocations(roots);
    assert.ok(locs.workshopDirs.includes(path.normalize(wsDir)));

    const inv = new WallpaperInventory({ steamRoots: [tmp] });
    inv.scan({});
    const listed = inv.list({}, {});
    assert.equal(listed.total, 2);

    const pkgItem = listed.items.find((i) => i.title === 'Packaged Scene');
    assert.ok(pkgItem);
    assert.equal(pkgItem.sceneEntryType, 'pkg');
    assert.equal(pkgItem.sceneEntryFile, 'scene.pkg');

    const loose = listed.items.find((i) => i.title === 'Loose Scene');
    assert.ok(loose);
    assert.equal(loose.sceneEntryType, 'loose');

    // Safe path checks
    assert.ok(inv.resolveSafePath(pkgItem.token, 'scene.pkg'));
    assert.equal(inv.resolveSafePath(pkgItem.token, '../1002/scene.json'), null);
    assert.equal(inv.resolveSafePath(pkgItem.token, '../../../../secret.txt'), null);
    assert.equal(inv.resolveSafePath(pkgItem.token, 'scene.pkg\0.txt'), null);
    assert.equal(inv.resolveSafePath(pkgItem.token, outsideFile), null);

    // Desktop sync matching
    const sync = inv.syncCurrentDesktop({});
    assert.equal(sync.monitors.length, 1);
    assert.equal(sync.monitors[0].token, pkgItem.token);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
