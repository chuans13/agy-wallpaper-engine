import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const dataDir = path.join(os.homedir(), '.gemini', 'config', 'plugin-data', 'agy-wallpaper-engine');
const daemonFile = path.join(dataDir, 'daemon.json');
const logFile = path.join(dataDir, 'daemon.log');

function resolveDaemonEntry() {
  const candidates = [
    path.join(__dirname, 'daemon.mjs'),
    path.join(ROOT, 'daemon', 'index.mjs'),
    path.join(ROOT, 'dist', 'daemon.mjs'),
  ];
  for (const fp of candidates) {
    if (fs.existsSync(fp)) return fp;
  }
  throw new Error(`Daemon entrypoint not found. Searched: ${candidates.join(', ')}`);
}

async function stopExistingIfAny() {
  if (!fs.existsSync(daemonFile)) return;
  try {
    const info = JSON.parse(fs.readFileSync(daemonFile, 'utf8'));
    if (info.mediaOrigin && info.sessionToken) {
      const headers = { 'Content-Type': 'application/json' };
      if (info.controlToken) headers['X-AGY-WE-Control'] = info.controlToken;
      await fetch(`${info.mediaOrigin}/${info.sessionToken}/api/teardown`, {
        method: 'POST',
        headers,
        body: '{}',
        signal: AbortSignal.timeout(1500),
      }).catch(() => {});
      await new Promise((r) => setTimeout(r, 300));
    }
    if (info.pid) {
      try { process.kill(info.pid); } catch {}
    }
  } catch {}
}

async function main() {
  fs.mkdirSync(dataDir, { recursive: true });
  try {
    const marker = path.join(dataDir, 'teardown-host.json');
    if (fs.existsSync(marker)) fs.unlinkSync(marker);
  } catch {}
  await stopExistingIfAny();

  const entry = resolveDaemonEntry();
  const outFd = fs.openSync(logFile, 'a');
  const child = spawn(process.execPath, [entry], {
    cwd: path.dirname(entry),
    detached: true,
    windowsHide: true,
    stdio: ['ignore', outFd, outFd],
  });
  child.unref();
  fs.closeSync(outFd);

  // Wait up to 6s for daemon.json with the new PID
  for (let i = 0; i < 30; i += 1) {
    await new Promise((r) => setTimeout(r, 200));
    if (fs.existsSync(daemonFile)) {
      try {
        const info = JSON.parse(fs.readFileSync(daemonFile, 'utf8'));
        if (info.pid === child.pid) {
          console.log(`Started agy-wallpaper-engine live daemon (pid=${info.pid}, origin=${info.mediaOrigin}, cdpPort=${info.cdpPort}, entry=${path.basename(entry)})`);
          return;
        }
      } catch {}
    }
  }
  console.log(`Spawned daemon pid=${child.pid}; check log at ${logFile}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
