import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { extractPresetSnapshot, LIMITS, parsePresetSnapshot } from '../server/settings-schema.mjs';
import { PluginStore } from '../server/store.mjs';

test('PluginStore handles 100 rounds of dual-instance alternating writes without losing updates', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-we-store-conc-'));
  try {
    const storeA = new PluginStore(dir);
    const storeB = new PluginStore(dir);

    for (let i = 0; i < 100; i += 1) {
      storeA.save({
        appearance: { homeBlur: i % 30 },
        favorites: [`fav_${i}`],
      });
      storeB.save({
        live: { fps: 20 + (i % 40) },
      });
      storeB.saveProps('tok1', { [`k${i % 20}`]: i });
    }

    const fresh = new PluginStore(dir);
    const s = fresh.get();
    assert.equal(s.appearance.homeBlur, 99 % 30);
    assert.deepEqual(s.favorites, ['fav_99']);
    assert.equal(s.live.fps, 20 + (99 % 40));
    assert.equal(s.propOverrides.tok1.k19, 99);
    assert.equal(s.propOverrides.tok1.k0, 80);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('PluginStore creates .bak backup and recovers from corrupt settings.json', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-we-store-bak-'));
  try {
    const store = new PluginStore(dir);
    store.save({ live: { veilAlpha: 0.42 } });
    store.save({ appearance: { accentHex: '#123456' } });
    assert.ok(fs.existsSync(store.backupPath));

    // Corrupt primary settings.json
    fs.writeFileSync(store.settingsPath, '{ broken json !!!', 'utf8');
    const recovered = new PluginStore(dir);
    assert.equal(recovered.recoveredFromBackup, true);
    assert.equal(recovered.get().live.veilAlpha, 0.42);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('PluginStore strictly rejects invalid types, out-of-range values, and oversized props', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-we-store-val-'));
  try {
    const store = new PluginStore(dir);
    assert.throws(() => store.save({ live: { fps: 'fast' } }), /Invalid number/);
    assert.throws(() => store.save({ live: { veilAlpha: 5 } }), /out of range/);
    assert.throws(() => store.save({ live: { textClarity: 'invalid-mode' } }), /Invalid value/);
    store.save({ live: { textClarity: 'stroke' } });
    assert.equal(store.get().live.textClarity, 'stroke');
    assert.throws(() => store.save({ appearance: { accentHex: 'not-a-hex' } }), /Invalid hex/);
    assert.throws(() => store.save('bad-patch'), /plain object/);

    const tooMany = {};
    for (let i = 0; i < LIMITS.MAX_PROPS_PER_TOKEN + 1; i += 1) tooMany[`p${i}`] = i;
    assert.throws(() => store.saveProps('tokA', tooMany), /Too many properties/);
    assert.throws(() => store.saveProps('tokA', { big: 'x'.repeat(LIMITS.MAX_PROP_VAL_LEN + 1) }), /exceeds/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('PluginStore.pruneStaleCaches removes expired unreferenced files while keeping protected tokens', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-we-store-prune-'));
  try {
    const store = new PluginStore(dir);
    store.save({
      favorites: ['favtok'],
      live: { activeToken: 'livetok' },
      rotation: { playlist: ['plottok'] },
    });

    const oldTime = new Date(Date.now() - 45 * 24 * 3600 * 1000);
    const makeOldFile = (fp) => {
      fs.mkdirSync(path.dirname(fp), { recursive: true });
      fs.writeFileSync(fp, 'data');
      fs.utimesSync(fp, oldTime, oldTime);
    };

    const staleBaked = path.join(store.bakedCacheDir, 'oldtok', 'home.webp');
    const keepBaked = path.join(store.bakedCacheDir, 'favtok', 'home.webp');
    const staleExtracted = path.join(store.extractedDir, 'oldtok-tex.jpg');
    const keepExtracted = path.join(store.extractedDir, 'livetok-tex.jpg');
    const staleFrame = path.join(store.liveFramesDir, 'oldtok.webp');
    const keepFrame = path.join(store.liveFramesDir, 'plottok.webp');
    const staleTmp = path.join(store.tmpDir, 'rec.webm');

    makeOldFile(staleBaked);
    makeOldFile(keepBaked);
    makeOldFile(staleExtracted);
    makeOldFile(keepExtracted);
    makeOldFile(staleFrame);
    makeOldFile(keepFrame);
    makeOldFile(staleTmp);
    fs.utimesSync(path.dirname(staleBaked), oldTime, oldTime);
    fs.utimesSync(path.dirname(keepBaked), oldTime, oldTime);

    const summary = store.pruneStaleCaches();
    assert.equal(summary.removedBaked, 1);
    assert.equal(summary.removedExtracted, 1);
    assert.equal(summary.removedLiveFrames, 1);
    assert.equal(summary.removedTmp, 1);
    assert.equal(fs.existsSync(staleBaked), false);
    assert.equal(fs.existsSync(keepBaked), true);
    assert.equal(fs.existsSync(staleExtracted), false);
    assert.equal(fs.existsSync(keepExtracted), true);
    assert.equal(fs.existsSync(staleFrame), false);
    assert.equal(fs.existsSync(keepFrame), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('preset snapshot export/import round-trips appearance, live, and rotation while stripping machine-local fields', () => {
  const settings = {
    customFolders: ['C:\\secret\\folder'],
    ffmpegPath: 'C:\\ffmpeg.exe',
    appearance: { homeBlur: 7, accentHex: '#00ffaa' },
    live: { activeToken: 'machine_tok', veilAlpha: 0.22, fps: 45 },
    rotation: { enabled: true, intervalMinutes: 15, shuffle: true, playlist: ['a', 'b'], currentIndex: 1, lastRotatedAt: 999 },
  };
  const snap = extractPresetSnapshot(settings);
  assert.equal(snap.schemaVersion, 1);
  assert.equal('activeToken' in snap.live, false);
  assert.equal('currentIndex' in snap.rotation, false);
  assert.equal('customFolders' in snap, false);

  const parsed = parsePresetSnapshot({ ...snap, customFolders: ['bad'], live: { ...snap.live, activeToken: 'evil' } });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.patch.appearance.homeBlur, 7);
  assert.equal(parsed.patch.live.veilAlpha, 0.22);
  assert.equal('activeToken' in parsed.patch.live, false);
  assert.equal(parsed.patch.rotation.intervalMinutes, 15);
  assert.equal(parsed.warnings.length >= 2, true);

  assert.equal(parsePresetSnapshot({ schemaVersion: 99, appearance: {} }).ok, false);
});
