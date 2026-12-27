import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isProcessAlive, probeLiveDaemon } from '../daemon/runtime.mjs';
import { discoverActiveCdpPort } from '../injector/cdp.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const TASK_NAME = 'AgyWallpaperLiveWatcher';
const DATA_DIR = path.join(os.homedir(), '.gemini', 'config', 'plugin-data', 'agy-wallpaper-engine');
const WATCHER_FILE = path.join(DATA_DIR, 'watcher.json');
const TEARDOWN_FILE = path.join(DATA_DIR, 'teardown-host.json');
const VBS_FILE = path.join(DATA_DIR, 'live-watcher.vbs');
const STARTUP_DIR = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
const STARTUP_VBS = path.join(STARTUP_DIR, 'agy-wallpaper-live-watcher.vbs');

function readJsonSafe(fp) {
  try {
    if (!fs.existsSync(fp)) return null;
    return JSON.parse(fs.readFileSync(fp, 'utf8'));
  } catch {
    return null;
  }
}

function queryScheduledTask() {
  try {
    execFileSync('schtasks.exe', ['/Query', '/TN', TASK_NAME], { stdio: 'ignore', windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

function writeVbsLauncher(vbsPath, nodeExe, watcherEntry) {
  fs.mkdirSync(path.dirname(vbsPath), { recursive: true });
  const esc = (s) => String(s).replace(/"/g, '""');
  const content = [
    'Set sh = CreateObject("WScript.Shell")',
    `sh.Run """${esc(nodeExe)}"" ""${esc(watcherEntry)}""", 0, False`,
    '',
  ].join('\r\n');
  fs.writeFileSync(vbsPath, content, 'utf8');
}

function stopExistingWatcher() {
  const info = readJsonSafe(WATCHER_FILE);
  if (info?.pid && isProcessAlive(info.pid)) {
    try { process.kill(info.pid); } catch {}
  }
  try { if (fs.existsSync(WATCHER_FILE)) fs.unlinkSync(WATCHER_FILE); } catch {}
}

async function getStatus() {
  const watcherInfo = readJsonSafe(WATCHER_FILE);
  const watcherAlive = Boolean(watcherInfo?.pid && isProcessAlive(watcherInfo.pid));
  const daemonProbe = await probeLiveDaemon(DATA_DIR);
  const cdp = await discoverActiveCdpPort();
  const teardownMarker = readJsonSafe(TEARDOWN_FILE);
  return {
    scheduledTaskExists: queryScheduledTask(),
    startupVbsExists: fs.existsSync(STARTUP_VBS),
    watcherAlive,
    watcherPid: watcherAlive ? watcherInfo.pid : null,
    daemonAlive: daemonProbe.alive,
    daemonPid: daemonProbe.alive ? daemonProbe.info.pid : null,
    daemonEmbedded: daemonProbe.alive ? Boolean(daemonProbe.info.embedded) : null,
    cdpPort: cdp?.port || null,
    teardownSuppressedPort: teardownMarker?.cdpPort || null,
    dataDir: DATA_DIR,
  };
}

async function install() {
  const watcherEntry = path.join(ROOT, 'dist', 'live-watcher.mjs');
  const daemonEntry = path.join(ROOT, 'dist', 'daemon.mjs');
  if (!fs.existsSync(watcherEntry) || !fs.existsSync(daemonEntry)) {
    throw new Error('Missing dist/live-watcher.mjs or dist/daemon.mjs. Run npm.cmd run build first.');
  }

  fs.mkdirSync(DATA_DIR, { recursive: true });
  try { if (fs.existsSync(TEARDOWN_FILE)) fs.unlinkSync(TEARDOWN_FILE); } catch {}
  stopExistingWatcher();

  writeVbsLauncher(VBS_FILE, process.execPath, watcherEntry);

  let mode = 'schtasks';
  try {
    const tr = `wscript.exe //B //Nologo "${VBS_FILE}"`;
    execFileSync(
      'schtasks.exe',
      ['/Create', '/SC', 'ONLOGON', '/RL', 'LIMITED', '/TN', TASK_NAME, '/TR', tr, '/F'],
      { stdio: 'pipe', windowsHide: true },
    );
    execFileSync('schtasks.exe', ['/Run', '/TN', TASK_NAME], { stdio: 'pipe', windowsHide: true });
  } catch (err) {
    mode = 'startup-vbs';
    writeVbsLauncher(STARTUP_VBS, process.execPath, watcherEntry);
    const child = spawn('wscript.exe', ['//B', '//Nologo', STARTUP_VBS], {
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
    });
    child.unref();
    console.warn(`[autostart] schtasks unavailable (${err?.message || err}); fell back to Startup folder`);
  }

  // Wait up to 6s for watcher.json & daemon.json (when Antigravity is running)
  for (let i = 0; i < 30; i += 1) {
    await new Promise((r) => setTimeout(r, 200));
    const st = await getStatus();
    if (st.watcherAlive && (!st.cdpPort || st.daemonAlive)) {
      console.log(JSON.stringify({ ok: true, mode, ...st }, null, 2));
      return;
    }
  }
  const st = await getStatus();
  console.log(JSON.stringify({ ok: st.watcherAlive, mode, ...st }, null, 2));
}

async function uninstall() {
  try {
    execFileSync('schtasks.exe', ['/End', '/TN', TASK_NAME], { stdio: 'ignore', windowsHide: true });
  } catch {}
  try {
    execFileSync('schtasks.exe', ['/Delete', '/TN', TASK_NAME, '/F'], { stdio: 'ignore', windowsHide: true });
  } catch {}
  try { if (fs.existsSync(STARTUP_VBS)) fs.unlinkSync(STARTUP_VBS); } catch {}
  try { if (fs.existsSync(VBS_FILE)) fs.unlinkSync(VBS_FILE); } catch {}
  stopExistingWatcher();

  // Also gracefully tear down any running standalone daemon
  const probe = await probeLiveDaemon(DATA_DIR);
  if (probe.alive && probe.info && !probe.info.embedded) {
    try {
      await fetch(`${probe.info.mediaOrigin}/${probe.info.sessionToken}/api/teardown`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-AGY-WE-Control': probe.info.controlToken,
        },
        body: '{}',
        signal: AbortSignal.timeout(2500),
      });
    } catch {}
    await new Promise((r) => setTimeout(r, 350));
  }
  console.log(JSON.stringify({ ok: true, uninstalled: true, ...(await getStatus()) }, null, 2));
}

const cmd = process.argv[2] || 'status';
if (cmd === 'install') {
  install().catch((err) => { console.error(err); process.exit(1); });
} else if (cmd === 'uninstall') {
  uninstall().catch((err) => { console.error(err); process.exit(1); });
} else {
  getStatus().then((st) => console.log(JSON.stringify(st, null, 2))).catch((err) => { console.error(err); process.exit(1); });
}
