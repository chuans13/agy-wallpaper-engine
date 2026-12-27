import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { extractEmbeddedMp4, extractEmbeddedTexImage, parsePkgHeaderFromBuffer } from '../server/mp4-extract.mjs';

function buildSyntheticPkg(entries) {
  const version = Buffer.from('PKGV0010', 'ascii');
  const parts = [];
  const verLenBuf = Buffer.alloc(4);
  verLenBuf.writeInt32LE(version.length, 0);
  parts.push(verLenBuf, version);

  const countBuf = Buffer.alloc(4);
  countBuf.writeInt32LE(entries.length, 0);
  parts.push(countBuf);

  let dataOffset = 0;
  const payloads = [];
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const dataBuf = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data);
    const nameLenBuf = Buffer.alloc(4);
    nameLenBuf.writeInt32LE(nameBuf.length, 0);
    const offLenBuf = Buffer.alloc(8);
    offLenBuf.writeUInt32LE(dataOffset, 0);
    offLenBuf.writeUInt32LE(dataBuf.length, 4);
    parts.push(nameLenBuf, nameBuf, offLenBuf);
    payloads.push(dataBuf);
    dataOffset += dataBuf.length;
  }
  return Buffer.concat([...parts, ...payloads]);
}

test('parsePkgHeaderFromBuffer rejects malformed buffers', () => {
  assert.throws(() => parsePkgHeaderFromBuffer(Buffer.from('NOPE')), /too small|magic/i);
  assert.throws(() => parsePkgHeaderFromBuffer(Buffer.alloc(32, 0xff)), /Invalid/i);
});

test('extractEmbeddedMp4 extracts largest mp4 entry and caches result', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-we-pkg-'));
  try {
    const pkgPath = path.join(tmp, 'scene.pkg');
    const pkg = buildSyntheticPkg([
      { name: 'scene.json', data: '{}' },
      { name: 'small.mp4', data: 'tiny' },
      { name: 'main.mp4', data: 'MAIN-VIDEO-PAYLOAD-123456' },
    ]);
    fs.writeFileSync(pkgPath, pkg);

    const first = extractEmbeddedMp4(pkgPath, tmp, 'tok1');
    assert.equal(first.found, true);
    assert.equal(first.entryName, 'main.mp4');
    assert.equal(first.cached, false);
    assert.equal(fs.readFileSync(first.filePath, 'utf8'), 'MAIN-VIDEO-PAYLOAD-123456');

    const second = extractEmbeddedMp4(pkgPath, tmp, 'tok1');
    assert.equal(second.found, true);
    assert.equal(second.cached, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('extractEmbeddedTexImage extracts primary embedded JPEG/PNG, skips masks, and caches', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-we-tex-'));
  try {
    const fakeJpg = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
      Buffer.alloc(6000, 0x42),
      Buffer.from([0xff, 0xd9]),
    ]);
    const fakeMaskJpg = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
      Buffer.alloc(8000, 0x11),
      Buffer.from([0xff, 0xd9]),
    ]);
    const texHeader = Buffer.from('TEXV0005\x00TEXI0001\x00' + 'x'.repeat(32), 'binary');
    const pkgPath = path.join(tmp, 'scene.pkg');
    const pkg = buildSyntheticPkg([
      { name: 'scene.json', data: '{}' },
      { name: 'materials/masks/big_mask.tex', data: Buffer.concat([texHeader, fakeMaskJpg]) },
      { name: 'materials/main_art.tex', data: Buffer.concat([texHeader, fakeJpg, Buffer.from('trailing')]) },
    ]);
    fs.writeFileSync(pkgPath, pkg);

    const first = extractEmbeddedTexImage(pkgPath, tmp, 'jtok');
    assert.equal(first.found, true);
    assert.equal(first.entryName, 'materials/main_art.tex');
    assert.equal(first.ext, '.jpg');
    assert.equal(first.cached, false);
    assert.deepEqual(fs.readFileSync(first.filePath), fakeJpg);

    const second = extractEmbeddedTexImage(pkgPath, tmp, 'jtok');
    assert.equal(second.found, true);
    assert.equal(second.cached, true);

    // PNG extraction case
    const fakePng = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(5000, 0x33),
      Buffer.from([0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]),
    ]);
    const pngPkgPath = path.join(tmp, 'png.pkg');
    fs.writeFileSync(pngPkgPath, buildSyntheticPkg([
      { name: 'materials/bg.tex', data: Buffer.concat([texHeader, fakePng, Buffer.from('end')]) },
    ]));
    const pngRes = extractEmbeddedTexImage(pngPkgPath, tmp, 'ptok');
    assert.equal(pngRes.found, true);
    assert.equal(pngRes.ext, '.png');
    assert.deepEqual(fs.readFileSync(pngRes.filePath), fakePng);

    // No embedded image case
    const emptyPkgPath = path.join(tmp, 'empty.pkg');
    fs.writeFileSync(emptyPkgPath, buildSyntheticPkg([
      { name: 'materials/raw.tex', data: Buffer.alloc(6000, 0x00) },
    ]));
    const emptyRes = extractEmbeddedTexImage(emptyPkgPath, tmp, 'etok');
    assert.equal(emptyRes.found, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
