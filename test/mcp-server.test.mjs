import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';
import vm from 'node:vm';

const SERVER_BUNDLE = path.resolve('dist/server.mjs');

function spawnMcpClient(extraArgs = []) {
  const proc = spawn(
    process.execPath,
    [SERVER_BUNDLE, `--plugin-root=${path.resolve('.')}`, ...extraArgs],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  );

  const rl = readline.createInterface({ input: proc.stdout });
  const pending = new Map();
  let nextId = 1;
  const badStdout = [];
  let stderr = '';

  proc.stderr.on('data', (d) => { stderr += d.toString(); });

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      badStdout.push(trimmed);
      return;
    }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });

  const rpc = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });

  const init = async () => {
    const res = await rpc('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'test-client', version: '1.0.0' },
    });
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    return res;
  };

  return { proc, rl, rpc, init, badStdout, getStderr: () => stderr };
}

async function waitForFile(filePath, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(filePath)) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

async function waitForExit(proc, timeoutMs = 5000) {
  if (proc.exitCode !== null) return proc.exitCode;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Process did not exit in time')), timeoutMs);
    proc.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

test('MCP server stdio integration: tools visibility, CSP resource, and core calls', async () => {
  assert.ok(fs.existsSync(SERVER_BUNDLE), 'Run npm.cmd run build before running mcp-server.test.mjs');
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-we-mcp-'));
  const client = spawnMcpClient([`--data-dir=${tmpData}`, '--no-live']);

  try {
    const init = await client.init();
    assert.equal(init.serverInfo.name, 'agy-wallpaper-engine');

    const toolsRes = await client.rpc('tools/list');
    const visibleToModel = toolsRes.tools.filter((t) => {
      const vis = t._meta?.ui?.visibility;
      return !Array.isArray(vis) || vis.includes('model');
    });
    assert.equal(visibleToModel.length, 1);
    assert.equal(visibleToModel[0].name, 'open_wallpaper_studio');
    assert.equal(visibleToModel[0]._meta?.ui?.resourceUri, 'ui://wallpaper-engine/studio.html');
    const entrypoints = visibleToModel[0]._meta?.['com.google.antigravity/ui']?.entrypoints || [];
    assert.ok(entrypoints.some((e) => e.type === 'aux_pane' && e.hideFloatingComposer === true));
    assert.ok(entrypoints.some((e) => e.type === 'global'));

    const resList = await client.rpc('resources/list');
    const uiRes = resList.resources.find((r) => r.uri === 'ui://wallpaper-engine/studio.html');
    assert.ok(uiRes);
    assert.equal(uiRes.mimeType, 'text/html;profile=mcp-app');
    const cspDomains = uiRes._meta?.ui?.csp?.resourceDomains || [];
    assert.ok(cspDomains.some((d) => /^http:\/\/127\.0\.0\.1:\d+$/.test(d)));

    const resRead = await client.rpc('resources/read', { uri: 'ui://wallpaper-engine/studio.html' });
    const content = resRead.contents[0];
    assert.equal(content.mimeType, 'text/html;profile=mcp-app');
    assert.ok(content.text.length > 1000 && Buffer.byteLength(content.text, 'utf8') < 10 * 1024 * 1024);
    assert.ok(content._meta?.ui?.csp?.connectDomains?.some((d) => /^http:\/\/127\.0\.0\.1:\d+$/.test(d)));
    const scriptMatch = content.text.match(/<script>([\s\S]*)<\/script>/);
    assert.ok(scriptMatch, 'Inlined <script> must be present in studio.html');
    assert.ok(!scriptMatch[1].includes('<!-- __INLINE_JS__ -->'));
    assert.ok(!scriptMatch[1].includes('<!doctype html>'));
    assert.doesNotThrow(() => new vm.Script(scriptMatch[1], { filename: 'studio.html' }));

    const openRes = await client.rpc('tools/call', { name: 'open_wallpaper_studio', arguments: {} });
    assert.ok(openRes.structuredContent.mediaOrigin.startsWith('http://127.0.0.1:'));

    const listRes = await client.rpc('tools/call', { name: 'list_wallpapers', arguments: {} });
    assert.equal(typeof listRes.structuredContent.total, 'number');

    const syncRes = await client.rpc('tools/call', { name: 'sync_current_desktop', arguments: {} });
    assert.ok(syncRes.structuredContent.source);
    assert.deepEqual(client.badStdout, []);
  } finally {
    client.proc.kill();
    client.rl.close();
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('MCP server auto-starts embedded live layer cleanly, survives manual teardown, and exits on stdin EOF', async () => {
  assert.ok(fs.existsSync(SERVER_BUNDLE), 'Run npm.cmd run build before running mcp-server.test.mjs');
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-we-mcp-live-'));
  const daemonFile = path.join(tmpData, 'daemon.json');
  const client = spawnMcpClient([`--data-dir=${tmpData}`, '--no-cdp']);

  try {
    await client.init();
    const appeared = await waitForFile(daemonFile);
    assert.equal(appeared, true, `Expected embedded daemon.json; stderr=${client.getStderr()}`);

    const info = JSON.parse(fs.readFileSync(daemonFile, 'utf8'));
    assert.equal(info.pid, client.proc.pid);
    assert.equal(info.embedded, true);
    assert.ok(info.controlToken);

    // Zero non-JSON stdout contamination
    assert.deepEqual(client.badStdout, []);

    const apiBase = `${info.mediaOrigin}/${info.sessionToken}`;
    assert.equal((await fetch(`${apiBase}/api/state`)).status, 403);
    const stateRes = await fetch(`${apiBase}/api/state`, {
      headers: { 'X-AGY-WE-Control': info.controlToken },
    });
    assert.equal(stateRes.status, 200);
    const stateJson = await stateRes.json();
    assert.equal(stateJson.live.autoStartWithMcp, true);

    // Manual teardown stops embedded live layer WITHOUT killing the MCP server
    const td = await fetch(`${apiBase}/api/teardown`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AGY-WE-Control': info.controlToken },
      body: '{}',
    });
    assert.equal(td.status, 200);
    await new Promise((r) => setTimeout(r, 350));
    assert.equal(fs.existsSync(daemonFile), false);

    // MCP server stays alive and responsive
    const listRes = await client.rpc('tools/call', { name: 'list_wallpapers', arguments: {} });
    assert.equal(typeof listRes.structuredContent.total, 'number');
    assert.deepEqual(client.badStdout, []);

    // Closing stdin (Antigravity exit) terminates the MCP server cleanly with exit code 0
    client.proc.stdin.end();
    const code = await waitForExit(client.proc);
    assert.equal(code, 0);
  } finally {
    try { client.proc.kill(); } catch {}
    client.rl.close();
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('two MCP servers enforce single-instance embedded live ownership and clean up on owner exit', async () => {
  assert.ok(fs.existsSync(SERVER_BUNDLE), 'Run npm.cmd run build before running mcp-server.test.mjs');
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-we-mcp-dual-'));
  const daemonFile = path.join(tmpData, 'daemon.json');
  const c1 = spawnMcpClient([`--data-dir=${tmpData}`, '--no-cdp']);
  const c2 = spawnMcpClient([`--data-dir=${tmpData}`, '--no-cdp']);

  try {
    await Promise.all([c1.init(), c2.init()]);
    assert.equal(await waitForFile(daemonFile), true);
    await new Promise((r) => setTimeout(r, 300));

    const info = JSON.parse(fs.readFileSync(daemonFile, 'utf8'));
    assert.ok(info.pid === c1.proc.pid || info.pid === c2.proc.pid);
    assert.deepEqual(c1.badStdout, []);
    assert.deepEqual(c2.badStdout, []);

    const owner = info.pid === c1.proc.pid ? c1 : c2;
    const standby = owner === c1 ? c2 : c1;

    // Close owner stdin -> owner exits and removes its daemon.json
    owner.proc.stdin.end();
    assert.equal(await waitForExit(owner.proc), 0);
    await new Promise((r) => setTimeout(r, 150));
    if (fs.existsSync(daemonFile)) {
      const after = JSON.parse(fs.readFileSync(daemonFile, 'utf8'));
      assert.notEqual(after.pid, owner.proc.pid);
    }

    // Standby remains alive and clean
    const listRes = await standby.rpc('tools/call', { name: 'list_wallpapers', arguments: {} });
    assert.equal(typeof listRes.structuredContent.total, 'number');
    standby.proc.stdin.end();
    assert.equal(await waitForExit(standby.proc), 0);
    assert.equal(fs.existsSync(daemonFile), false);
  } finally {
    try { c1.proc.kill(); } catch {}
    try { c2.proc.kill(); } catch {}
    c1.rl.close();
    c2.rl.close();
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});
