import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isProcessAlive, probeLiveDaemon } from '../daemon/runtime.mjs';
import { discoverActiveCdpPort, listEligiblePages } from '../injector/cdp.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function resolveDataDir() {
  const arg = process.argv.find((a) => a.startsWith('--data-dir='));
  if (arg) return path.resolve(arg.slice('--data-dir='.length));
  return path.join(os.homedir(), '.gemini', 'config', 'plugin-data', 'agy-wallpaper-engine');
}

function resolveDaemonEntry(overrideEntry) {
  const candidates = [
    overrideEntry,
    path.join(__dirname, 'daemon.mjs'),
    path.join(ROOT, 'dist', 'daemon.mjs'),
    path.join(ROOT, 'daemon', 'index.mjs'),
  ].filter(Boolean);
  for (const fp of candidates) {
    if (fs.existsSync(fp)) return fp;
  }
  throw new Error(`Daemon entrypoint not found. Searched: ${candidates.join(', ')}`);
}

function readJsonSafe(fp) {
  try {
    if (!fs.existsSync(fp)) return null;
    return JSON.parse(fs.readFileSync(fp, 'utf8'));
  } catch {
    return null;
  }
}

function defaultSpawnDaemon({ daemonEntry, dataDir, logFile }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const outFd = fs.openSync(logFile, 'a');
  try {
    const child = spawn(
      process.execPath,
      [daemonEntry, '--exit-with-host', `--data-dir=${dataDir}`],
      {
        cwd: path.dirname(daemonEntry),
        detached: true,
        windowsHide: true,
        stdio: ['ignore', outFd, outFd],
      },
    );
    child.unref();
    return child.pid;
  } finally {
    try { fs.closeSync(outFd); } catch {}
  }
}

export function createLiveWatcher(options = {}) {
  const dataDir = options.dataDir || resolveDataDir();
  const daemonEntry = resolveDaemonEntry(options.daemonEntry);
  const pollMs = Math.max(500, Number(options.pollMs) || 3000);
  const spawnCooldownMs = options.spawnCooldownMs !== undefined ? Number(options.spawnCooldownMs) : 8000;
  const discoverCdp = options.discoverCdp || discoverActiveCdpPort;
  const listPages = options.listPages || listEligiblePages;
  const probeDaemon = options.probeDaemon || probeLiveDaemon;
  const spawnDaemon = options.spawnDaemon || defaultSpawnDaemon;
  const checkAlive = options.isProcessAlive || isProcessAlive;
  const nowFn = options.now || Date.now;
  const log = options.logger || ((msg) => {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.appendFileSync(path.join(dataDir, 'watcher.log'), `[${new Date().toISOString()}] ${msg}\n`, 'utf8');
    } catch {}
  });

  const watcherFile = path.join(dataDir, 'watcher.json');
  const teardownFile = path.join(dataDir, 'teardown-host.json');
  const logFile = path.join(dataDir, 'daemon.log');

  let timer = null;
  let ticking = false;
  let stopped = false;
  let lastSpawnAt = 0;

  const isAnotherWatcherRunning = () => {
    const existing = readJsonSafe(watcherFile);
    return Boolean(existing && existing.pid && existing.pid !== process.pid && checkAlive(existing.pid));
  };

  const writeWatcherInfo = () => {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(watcherFile, JSON.stringify({
      pid: process.pid,
      daemonEntry,
      startedAt: nowFn(),
    }, null, 2), 'utf8');
  };

  const tick = async () => {
    if (stopped || ticking) return { action: 'skip' };
    ticking = true;
    try {
      const found = await discoverCdp();
      const pages = found ? await listPages(found.port).catch(() => []) : [];

      if (!found || pages.length === 0) {
        if (fs.existsSync(teardownFile)) {
          try { fs.unlinkSync(teardownFile); } catch {}
          log('host closed; cleared teardown marker for next session');
        }
        return { action: 'idle' };
      }

      const marker = readJsonSafe(teardownFile);
      if (marker && Number(marker.cdpPort) === Number(found.port)) {
        return { action: 'suppressed-by-teardown', cdpPort: found.port };
      }

      const probe = await probeDaemon(dataDir);
      if (probe && probe.alive) {
        return { action: 'daemon-alive', cdpPort: found.port };
      }

      const now = nowFn();
      if (lastSpawnAt > 0 && now - lastSpawnAt < spawnCooldownMs) {
        return { action: 'cooldown', cdpPort: found.port };
      }

      lastSpawnAt = now;
      const pid = spawnDaemon({ daemonEntry, dataDir, logFile, cdpPort: found.port });
      log(`spawned standalone daemon (pid=${pid}, cdpPort=${found.port})`);
      return { action: 'spawned', pid, cdpPort: found.port };
    } catch (err) {
      log(`tick error: ${err?.message || String(err)}`);
      return { action: 'error', error: err?.message || String(err) };
    } finally {
      ticking = false;
    }
  };

  const start = async () => {
    if (isAnotherWatcherRunning()) {
      log('another live watcher is already running; exiting duplicate');
      return { started: false, reason: 'already-running' };
    }
    stopped = false;
    writeWatcherInfo();
    log(`watcher started (pid=${process.pid}, entry=${daemonEntry}, pollMs=${pollMs})`);
    await tick();
    timer = setInterval(() => { tick().catch(() => {}); }, pollMs);
    if (typeof timer.unref === 'function') timer.unref();
    return { started: true, pid: process.pid };
  };

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    const existing = readJsonSafe(watcherFile);
    if (existing && existing.pid === process.pid) {
      try { fs.unlinkSync(watcherFile); } catch {}
    }
    log('watcher stopped');
  };

  return { start, stop, tick, watcherFile, teardownFile };
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isDirect) {
  const watcher = createLiveWatcher();
  watcher.start().then((res) => {
    if (!res.started) {
      process.exit(0);
      return;
    }
    const onSig = () => {
      watcher.stop();
      process.exit(0);
    };
    process.on('SIGINT', onSig);
    process.on('SIGTERM', onSig);
    // Keep process alive (timer is unref'd in library mode)
    const keepAlive = setInterval(() => {}, 60_000);
    process.on('exit', () => clearInterval(keepAlive));
  }).catch((err) => {
    console.error('[agy-we-watcher] fatal:', err?.stack || err);
    process.exit(1);
  });
}
