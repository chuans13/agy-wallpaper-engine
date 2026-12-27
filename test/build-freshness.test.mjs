import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve('.');
const DIST_MANIFEST = path.join(ROOT, 'dist', 'manifest.json');
const DIST_DAEMON = path.join(ROOT, 'dist', 'daemon.mjs');

function sha256File(fp) {
  return crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex');
}

test('dist/manifest.json matches current source and artifact SHA-256 hashes', () => {
  assert.ok(fs.existsSync(DIST_MANIFEST), 'Run npm.cmd run build before testing freshness');
  const manifest = JSON.parse(fs.readFileSync(DIST_MANIFEST, 'utf8'));
  assert.equal(manifest.webwallglVersion, '3.5.1');

  for (const [rel, expected] of Object.entries(manifest.sources || {})) {
    const abs = path.join(ROOT, rel);
    assert.ok(fs.existsSync(abs), `Missing source listed in manifest: ${rel}`);
    assert.equal(sha256File(abs), expected, `Stale source hash for ${rel}`);
  }
  for (const [rel, expected] of Object.entries(manifest.artifacts || {})) {
    const abs = path.join(ROOT, rel);
    assert.ok(fs.existsSync(abs), `Missing artifact listed in manifest: ${rel}`);
    assert.equal(sha256File(abs), expected, `Stale artifact hash for ${rel}`);
  }
});

test('bundled dist/daemon.mjs boots cleanly with --no-cdp, enforces control token, and tears down gracefully', async () => {
  assert.ok(fs.existsSync(DIST_DAEMON), 'Run npm.cmd run build before testing dist/daemon.mjs');
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-we-dist-daemon-'));
  const daemonJsonPath = path.join(tmpData, 'daemon.json');

  const proc = spawn(process.execPath, [DIST_DAEMON, '--no-cdp', `--data-dir=${tmpData}`], {
    cwd: path.join(ROOT, 'dist'),
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  proc.stderr.on('data', (d) => { stderr += d.toString(); });

  try {
    let info = null;
    for (let i = 0; i < 40; i += 1) {
      await new Promise((r) => setTimeout(r, 150));
      if (fs.existsSync(daemonJsonPath)) {
        info = JSON.parse(fs.readFileSync(daemonJsonPath, 'utf8'));
        break;
      }
    }
    assert.ok(info, `dist/daemon.mjs did not write daemon.json. stderr=${stderr}`);
    assert.ok(info.controlToken);

    const apiBase = `${info.mediaOrigin}/${info.sessionToken}`;
    const unauth = await fetch(`${apiBase}/api/state`);
    assert.equal(unauth.status, 403);

    const authed = await fetch(`${apiBase}/api/state`, {
      headers: { 'X-AGY-WE-Control': info.controlToken },
    });
    assert.equal(authed.status, 200);
    const body = await authed.json();
    assert.equal(body.live.fit, 'cover');

    const td = await fetch(`${apiBase}/api/teardown`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AGY-WE-Control': info.controlToken },
      body: '{}',
    });
    assert.equal(td.status, 200);

    await new Promise((resolve) => proc.once('exit', resolve));
    assert.equal(fs.existsSync(daemonJsonPath), false);
  } finally {
    try { proc.kill(); } catch {}
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('native sidecar manifest is valid and sidecars/daemon/main.mjs boots, authenticates, and tears down cleanly', async () => {
  const sidecarJsonPath = path.join(ROOT, 'sidecars', 'daemon', 'sidecar.json');
  const sidecarMainPath = path.join(ROOT, 'sidecars', 'daemon', 'main.mjs');
  assert.ok(fs.existsSync(sidecarJsonPath));
  assert.ok(fs.existsSync(sidecarMainPath));

  const spec = JSON.parse(fs.readFileSync(sidecarJsonPath, 'utf8'));
  assert.equal(spec.command, 'node');
  assert.deepEqual(spec.args, ['main.mjs']);
  assert.ok(spec.restart_policy);
  assert.ok(spec.display_name);

  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-we-sidecar-'));
  const daemonJsonPath = path.join(tmpData, 'daemon.json');
  const proc = spawn(process.execPath, [sidecarMainPath, '--no-cdp', `--data-dir=${tmpData}`], {
    cwd: path.dirname(sidecarMainPath),
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  proc.stderr.on('data', (d) => { stderr += d.toString(); });

  try {
    let info = null;
    for (let i = 0; i < 40; i += 1) {
      await new Promise((r) => setTimeout(r, 150));
      if (fs.existsSync(daemonJsonPath)) {
        info = JSON.parse(fs.readFileSync(daemonJsonPath, 'utf8'));
        break;
      }
    }
    assert.ok(info, `sidecars/daemon/main.mjs did not write daemon.json. stderr=${stderr}`);
    assert.equal(info.pid, proc.pid);
    assert.ok(info.controlToken);

    const apiBase = `${info.mediaOrigin}/${info.sessionToken}`;
    assert.equal((await fetch(`${apiBase}/api/state`)).status, 403);
    assert.equal((await fetch(`${apiBase}/api/state`, {
      headers: { 'X-AGY-WE-Control': info.controlToken },
    })).status, 200);

    const td = await fetch(`${apiBase}/api/teardown`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AGY-WE-Control': info.controlToken },
      body: '{}',
    });
    assert.equal(td.status, 200);

    await new Promise((resolve) => proc.once('exit', resolve));
    assert.equal(fs.existsSync(daemonJsonPath), false);
  } finally {
    try { proc.kill(); } catch {}
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});
