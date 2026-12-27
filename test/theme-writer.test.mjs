import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  applyWallpaperToTheme,
  buildThemePair,
  compositeOver,
  contrastRatio,
  MAX_WALLPAPER_BYTES,
  parseSchemeColor,
  THEME_LABEL,
} from '../server/theme-writer.mjs';

const RESERVED_LABELS = new Set([
  'Default', 'Catppuccin', 'Everforest', 'Gruvbox Material',
  'Default Light', 'Legacy Light', 'One Light', 'Solarized Light',
  'Default Dark', 'Legacy Dark', 'Dracula', 'Monokai', 'Nord',
  'One Dark Pro', 'Solarized Dark', 'Tokyo Night', 'Vesper',
]);

test('parseSchemeColor converts WE float RGB string to hex', () => {
  assert.equal(parseSchemeColor('1 0.5 0'), '#ff8000');
  assert.equal(parseSchemeColor('invalid'), null);
});

test('buildThemePair enforces WCAG AA contrast, opaque core seeds, and non-reserved label', () => {
  for (const accent of ['#000000', '#ffffff', '#ffff00', '#38bdf8', '#ec4899']) {
    const { darkTheme, lightTheme } = buildThemePair({
      accentHex: accent,
      homeAsset: 'assets/home-12345678.webp',
      chatAsset: 'assets/chat-87654321.webp',
    });

    for (const theme of [darkTheme, lightTheme]) {
      assert.equal(theme.label, THEME_LABEL);
      assert.ok(!RESERVED_LABELS.has(theme.label));

      // Core seeds must be opaque #rrggbb
      for (const k of ['background', 'foreground', 'primary', 'primaryForeground', 'codeForeground']) {
        assert.match(theme.seeds[k], /^#[0-9a-f]{6}$/i, `${theme.mode} core seed ${k} must be opaque`);
      }

      // Extra glass seeds carry #rrggbbaa
      assert.match(theme.seeds.card, /^#[0-9a-f]{8}$/i);
      assert.match(theme.seeds.sidebar, /^#[0-9a-f]{8}$/i);

      const cardComp = compositeOver(theme.seeds.card, theme.seeds.background);
      assert.ok(contrastRatio(theme.seeds.foreground, theme.seeds.background) >= 4.5);
      assert.ok(contrastRatio(theme.seeds.foreground, cardComp) >= 4.5);
      assert.ok(contrastRatio(theme.seeds.primaryForeground, theme.seeds.primary) >= 4.5);
      assert.ok(contrastRatio(theme.seeds.link, cardComp) >= 3.0);
      assert.ok(contrastRatio(theme.syntax.comment, cardComp) >= 3.0);
    }
  }
});

test('applyWallpaperToTheme writes atomically, cleans old hashed assets, preserves logo.svg, and rejects >4 MiB', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-we-theme-'));
  try {
    const assetsDir = path.join(tmp, 'assets');
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.writeFileSync(path.join(assetsDir, 'logo.svg'), '<svg></svg>');

    const first = applyWallpaperToTheme({
      pluginRoot: tmp,
      homeBuffer: Buffer.from('home-v1'),
      chatBuffer: Buffer.from('chat-v1'),
      accentHex: '#6366f1',
    });
    assert.ok(fs.existsSync(first.darkThemePath));
    assert.ok(fs.existsSync(first.lightThemePath));
    assert.ok(fs.existsSync(path.join(tmp, first.homeAsset)));
    assert.ok(fs.existsSync(path.join(tmp, first.chatAsset)));

    const second = applyWallpaperToTheme({
      pluginRoot: tmp,
      homeBuffer: Buffer.from('home-v2'),
      chatBuffer: Buffer.from('chat-v2'),
      accentHex: '#38bdf8',
    });
    assert.notEqual(second.homeAsset, first.homeAsset);
    assert.ok(!fs.existsSync(path.join(tmp, first.homeAsset)));
    assert.ok(!fs.existsSync(path.join(tmp, first.chatAsset)));
    assert.ok(fs.existsSync(path.join(tmp, second.homeAsset)));
    assert.ok(fs.existsSync(path.join(assetsDir, 'logo.svg')));

    assert.throws(
      () => applyWallpaperToTheme({
        pluginRoot: tmp,
        homeBuffer: Buffer.alloc(MAX_WALLPAPER_BYTES + 1),
      }),
      /4 MiB/,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
