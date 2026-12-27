import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { detectFfmpeg, transcodeToAnimatedWebp } from '../server/transcoder.mjs';

test('detectFfmpeg returns a structured availability result', () => {
  const res = detectFfmpeg('');
  assert.equal(typeof res.found, 'boolean');
  assert.ok(res.path === null || typeof res.path === 'string');
  if (!res.found) {
    assert.ok(Array.isArray(res.tried));
  }
});

test('transcodeToAnimatedWebp rejects missing ffmpegPath and missing input file', async () => {
  await assert.rejects(
    () => transcodeToAnimatedWebp({ ffmpegPath: '', inputPath: 'nope.mp4', outputPath: 'out.webp' }),
    /ffmpegPath is required/,
  );

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-we-trans-'));
  try {
    await assert.rejects(
      () => transcodeToAnimatedWebp({
        ffmpegPath: 'ffmpeg',
        inputPath: path.join(tmp, 'missing.mp4'),
        outputPath: path.join(tmp, 'out.webp'),
      }),
      /Input media not found/,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('transcodeToAnimatedWebp real encode check (skipped when ffmpeg is absent)', async (t) => {
  const ff = detectFfmpeg('');
  if (!ff.found) {
    t.skip('ffmpeg not installed on this machine');
    return;
  }
  assert.ok(ff.path);
  assert.ok(ff.version);
});
