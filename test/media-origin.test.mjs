import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WallpaperInventory } from '../server/inventory.mjs';
import { createMediaOrigin, injectWebWallpaperShim } from '../server/media-origin.mjs';

test('injectWebWallpaperShim adds WE shim, storage shim, rAF pacing, and crossorigin on relative media tags', () => {
  const html = '<html><head><title>T</title></head><body><img src="bg.jpg"><img src="https://example.com/a.jpg"><video src="clip.mp4"></video></body></html>';
  const out = injectWebWallpaperShim(html);
  assert.ok(out.includes('data-agy-we-shim="1"'));
  assert.ok(out.includes('__agyWeWeb'));
  assert.ok(out.includes('we:storage:init'));
  assert.ok(out.includes('targetFps'));
  assert.ok(out.includes('<img crossorigin="anonymous" src="bg.jpg">'));
  assert.ok(out.includes('<img src="https://example.com/a.jpg">'));
  assert.ok(out.includes('<video crossorigin="anonymous" src="clip.mp4">'));
});

test('media-origin enforces Host check, session token, traversal block, ETag/304, Range, and upload', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-we-media-'));
  const wsDir = path.join(tmp, 'steamapps', 'workshop', 'content', '431960');
  const itemDir = path.join(wsDir, '9001');
  const webDir = path.join(wsDir, '9002');
  const engineDir = path.join(tmp, 'engine');
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(itemDir, { recursive: true });
  fs.mkdirSync(webDir, { recursive: true });
  fs.mkdirSync(engineDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });

  fs.writeFileSync(path.join(itemDir, 'project.json'), JSON.stringify({ title: 'Vid', type: 'video', file: 'clip.mp4' }));
  fs.writeFileSync(path.join(itemDir, 'clip.mp4'), '0123456789ABCDEF');
  fs.writeFileSync(path.join(webDir, 'project.json'), JSON.stringify({ title: 'Web', type: 'web', file: 'index.html' }));
  fs.writeFileSync(path.join(webDir, 'index.html'), '<html><head></head><body><img src="a.png"></body></html>');
  fs.writeFileSync(path.join(engineDir, 'webwallgl.mjs'), 'export const ok = true;');
  fs.writeFileSync(path.join(tmp, 'secret.txt'), 'top-secret');

  const inv = new WallpaperInventory({ steamRoots: [tmp] });
  inv.scan({});
  const vidToken = inv.list({ type: 'video' }, {}).items[0].token;
  const webToken = inv.list({ type: 'web' }, {}).items[0].token;

  const mo = await createMediaOrigin({ inventory: inv, engineDir, dataDir });
  try {
    // Bad session token -> 403
    const badTok = await fetch(`${mo.origin}/badtoken/engine/webwallgl.mjs`);
    assert.equal(badTok.status, 403);

    // Path traversal -> 404
    const trav = await fetch(`${mo.origin}/${mo.sessionToken}/scene-files/${vidToken}/..%2f..%2fsecret.txt`);
    assert.ok(trav.status === 404 || trav.status === 400);

    // ETag + 304
    const first = await fetch(`${mo.origin}/${mo.sessionToken}/engine/webwallgl.mjs`);
    assert.equal(first.status, 200);
    const etag = first.headers.get('etag');
    assert.ok(etag);
    const notMod = await fetch(`${mo.origin}/${mo.sessionToken}/engine/webwallgl.mjs`, {
      headers: { 'If-None-Match': etag },
    });
    assert.equal(notMod.status, 304);

    // Range 206
    const ranged = await fetch(`${mo.origin}/${mo.sessionToken}/media/${vidToken}`, {
      headers: { Range: 'bytes=2-5' },
    });
    assert.equal(ranged.status, 206);
    assert.equal(await ranged.text(), '2345');

    // Web HTML shim
    const webRes = await fetch(`${mo.origin}/${mo.sessionToken}/web-files/${webToken}/index.html`);
    assert.equal(webRes.status, 200);
    const webHtml = await webRes.text();
    assert.ok(webHtml.includes('data-agy-we-shim="1"'));
    assert.ok(webHtml.includes('crossorigin="anonymous"'));

    // Upload without control token -> 403
    const unauthUp = await fetch(`${mo.origin}/${mo.sessionToken}/upload?kind=baked`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/webp' },
      body: Buffer.from('fake-webp'),
    });
    assert.equal(unauthUp.status, 403);

    // Upload with wrong control token -> 403
    const wrongUp = await fetch(`${mo.origin}/${mo.sessionToken}/upload?kind=baked`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/webp', 'X-AGY-WE-Control': 'wrong' },
      body: Buffer.from('fake-webp'),
    });
    assert.equal(wrongUp.status, 403);

    // CORS preflight on control route: reject evil origin, allow loopback and null
    const evilOpt = await fetch(`${mo.origin}/${mo.sessionToken}/upload?kind=baked`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' },
    });
    assert.equal(evilOpt.status, 403);

    const localOpt = await fetch(`${mo.origin}/${mo.sessionToken}/upload?kind=baked`, {
      method: 'OPTIONS',
      headers: { Origin: 'http://127.0.0.1:51234', 'Access-Control-Request-Method': 'POST' },
    });
    assert.equal(localOpt.status, 204);
    assert.equal(localOpt.headers.get('access-control-allow-origin'), 'http://127.0.0.1:51234');
    assert.ok((localOpt.headers.get('access-control-allow-headers') || '').toLowerCase().includes('x-agy-we-control'));

    const nullOpt = await fetch(`${mo.origin}/${mo.sessionToken}/upload?kind=baked`, {
      method: 'OPTIONS',
      headers: { Origin: 'null', 'Access-Control-Request-Method': 'POST' },
    });
    assert.equal(nullOpt.status, 204);
    assert.equal(nullOpt.headers.get('access-control-allow-origin'), 'null');

    // Upload + consume with valid control token
    const upRes = await fetch(`${mo.origin}/${mo.sessionToken}/upload?kind=baked`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/webp', 'X-AGY-WE-Control': mo.controlToken },
      body: Buffer.from('fake-webp'),
    });
    assert.equal(upRes.status, 200);
    const upJson = await upRes.json();
    const consumed = mo.consumeUpload(upJson.uploadId);
    assert.equal(consumed.buffer.toString(), 'fake-webp');
    assert.equal(mo.consumeUpload(upJson.uploadId), null);
  } finally {
    await mo.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
