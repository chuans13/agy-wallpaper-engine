#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { probeLiveDaemon, startLiveDaemon } from '../../dist/daemon.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..', '..');

function resolveDataDir() {
  const arg = process.argv.find((a) => a.startsWith('--data-dir='));
  if (arg) return path.resolve(arg.slice('--data-dir='.length));
  return path.join(os.homedir(), '.gemini', 'config', 'plugin-data', 'agy-wallpaper-engine');
}

async function main() {
  const dataDir = resolveDataDir();
  const noCdp = process.argv.includes('--no-cdp');
  const engineDir = path.join(PLUGIN_ROOT, 'dist', 'webwallgl');

  // Single-instance guard: exit cleanly if another live daemon is already healthy
  const probe = await probeLiveDaemon(dataDir);
  if (probe.alive && probe.info && probe.info.pid !== process.pid) {
    process.stderr.write(`[agy-we-sidecar] live daemon already running (pid=${probe.info.pid}); exiting duplicate\n`);
    process.exit(0);
    return;
  }

  // Sidecar boot represents an explicit host start or user re-enable; clear prior teardown marker
  try {
    const marker = path.join(dataDir, 'teardown-host.json');
    if (fs.existsSync(marker)) fs.unlinkSync(marker);
  } catch {}

  const daemon = await startLiveDaemon({
    dataDir,
    engineDir,
    exitWithHost: !noCdp,
    noCdp,
    pluginRoot: null,
  });

  console.log(`[agy-we-sidecar] running | origin=${daemon.mediaOrigin.origin} | wallpapers=${daemon.inventory.itemsByToken.size} | attached=${daemon.attached.size}`);

  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    daemon.close(true).finally(() => process.exit(0));
  };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
    try { process.on(sig, shutdown); } catch {}
  }
}

main().catch((err) => {
  process.stderr.write(`[agy-we-sidecar] fatal: ${err?.stack || err}\n`);
  process.exit(1);
});
