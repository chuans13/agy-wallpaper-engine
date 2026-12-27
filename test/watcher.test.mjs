import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createLiveWatcher } from '../scripts/live-watcher.mjs';

test('createLiveWatcher spawns on host open, avoids duplicates, honors teardown marker, and respawns on next session', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-we-watcher-'));
  const fakeDaemonEntry = path.join(dataDir, 'daemon.mjs');
  fs.writeFileSync(fakeDaemonEntry, '// stub');

  let cdpPort = 50001;
  let pages = [{ id: 'p1' }];
  let daemonAlive = false;
  let clock = 1000;
  const spawns = [];

  const watcher = createLiveWatcher({
    dataDir,
    daemonEntry: fakeDaemonEntry,
    spawnCooldownMs: 5000,
    now: () => clock,
    discoverCdp: async () => (cdpPort ? { port: cdpPort } : null),
    listPages: async () => pages,
    probeDaemon: async () => ({ alive: daemonAlive }),
    isProcessAlive: () => false,
    logger: () => {},
    spawnDaemon: (args) => {
      spawns.push(args);
      daemonAlive = true;
      return 10000 + spawns.length;
    },
  });

  try {
    // 1. Host open, no daemon -> spawn once
    const r1 = await watcher.tick();
    assert.equal(r1.action, 'spawned');
    assert.equal(spawns.length, 1);

    // 2. Host still open, daemon alive -> do not duplicate spawn
    clock += 4000;
    const r2 = await watcher.tick();
    assert.equal(r2.action, 'daemon-alive');
    assert.equal(spawns.length, 1);

    // 3. Manual teardown for current session (cdpPort 50001) -> suppressed
    daemonAlive = false;
    fs.writeFileSync(watcher.teardownFile, JSON.stringify({ cdpPort: 50001, at: clock }));
    clock += 10000;
    const r3 = await watcher.tick();
    assert.equal(r3.action, 'suppressed-by-teardown');
    assert.equal(spawns.length, 1);

    // 4. Host closes -> idle & clears teardown marker
    cdpPort = null;
    pages = [];
    const r4 = await watcher.tick();
    assert.equal(r4.action, 'idle');
    assert.equal(fs.existsSync(watcher.teardownFile), false);

    // 5. Host reopens on a new port -> spawns cleanly again
    cdpPort = 50002;
    pages = [{ id: 'p2' }];
    clock += 10000;
    const r5 = await watcher.tick();
    assert.equal(r5.action, 'spawned');
    assert.equal(r5.cdpPort, 50002);
    assert.equal(spawns.length, 2);
  } finally {
    watcher.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
