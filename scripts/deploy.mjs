import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const TARGET = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'agy-wallpaper-engine');

function copyFileReal(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

function copyDirReal(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDirReal(s, d);
    else if (entry.isFile()) fs.copyFileSync(s, d);
  }
}

function main() {
  const required = [
    'plugin.json',
    'assets/logo.svg',
    'sidecars/daemon/sidecar.json',
    'sidecars/daemon/main.mjs',
    'dist/daemon.mjs',
    'dist/remove.mjs',
    'dist/client-runtime.js',
    'dist/manifest.json',
  ];
  for (const rel of required) {
    const fp = path.join(ROOT, rel);
    if (!fs.existsSync(fp)) {
      throw new Error(`Missing build artifact: ${rel}. Run npm.cmd run build first.`);
    }
  }

  fs.mkdirSync(TARGET, { recursive: true });

  // Remove stale v1 MCP/Theme files so deployed bundle is a pure native Sidecar plugin
  const stalePaths = [
    'mcp_config.json',
    'dist/server.mjs',
    'dist/app.html',
    'dist/start-bg.mjs',
    'dist/live-watcher.mjs',
    'themes',
  ];
  for (const rel of stalePaths) {
    const fp = path.join(TARGET, rel);
    if (fs.existsSync(fp)) {
      fs.rmSync(fp, { recursive: true, force: true });
      console.log(`Removed stale legacy artifact: ${rel}`);
    }
  }

  // Copy real files (never symlinks/junctions)
  for (const rel of required) {
    copyFileReal(path.join(ROOT, rel), path.join(TARGET, rel));
  }

  const webwallSrc = path.join(ROOT, 'dist', 'webwallgl');
  const webwallDst = path.join(TARGET, 'dist', 'webwallgl');
  if (fs.existsSync(webwallDst)) {
    fs.rmSync(webwallDst, { recursive: true, force: true });
  }
  copyDirReal(webwallSrc, webwallDst);

  console.log(`Deployed pure sidecar plugin agy-wallpaper-engine to ${TARGET}`);
}

main();
