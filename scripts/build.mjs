import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const MAX_APP_HTML_BYTES = 10 * 1024 * 1024;
const NODE_BANNER = `import { createRequire as __createRequire } from 'node:module';\nconst require = __createRequire(import.meta.url);\n`;

function copyDirRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const dstPath = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function listTrackedFiles(relDir) {
  const absDir = path.join(ROOT, relDir);
  if (!fs.existsSync(absDir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    const rel = path.posix.join(relDir.replace(/\\/g, '/'), entry.name);
    if (entry.isDirectory()) results.push(...listTrackedFiles(rel));
    else if (entry.isFile() && /\.(mjs|js|ts|tsx|css|html|json)$/i.test(entry.name)) {
      results.push(rel);
    }
  }
  return results.sort();
}

async function bundleNodeEntry(entryRel, outRel) {
  await esbuild.build({
    entryPoints: [path.join(ROOT, entryRel)],
    outfile: path.join(ROOT, outRel),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    sourcemap: false,
    logLevel: 'info',
    banner: { js: NODE_BANNER },
  });
}

async function buildServer() {
  await bundleNodeEntry('server/index.mjs', 'dist/server.mjs');
}

async function buildLiveBundles() {
  await bundleNodeEntry('daemon/index.mjs', 'dist/daemon.mjs');
  await bundleNodeEntry('daemon/remove.mjs', 'dist/remove.mjs');
  await bundleNodeEntry('scripts/start-bg.mjs', 'dist/start-bg.mjs');
  await bundleNodeEntry('scripts/live-watcher.mjs', 'dist/live-watcher.mjs');
  const runtimeSrc = path.join(ROOT, 'injector', 'client-runtime.js');
  const runtimeCode = fs.readFileSync(runtimeSrc, 'utf8');
  // Validate client-runtime syntax standalone (wrapped in function to allow top-level return guard)
  new vm.Script(`(function(__AGY_WE_BOOT__){\n${runtimeCode}\n})`, { filename: 'dist/client-runtime.js' });
  fs.writeFileSync(path.join(DIST, 'client-runtime.js'), runtimeCode, 'utf8');
  console.log('Copied and syntax-checked dist/client-runtime.js');
}

async function buildApp() {
  const result = await esbuild.build({
    entryPoints: [path.join(ROOT, 'app', 'src', 'main.tsx')],
    bundle: true,
    write: false,
    outdir: path.join(DIST, '_app_tmp'),
    platform: 'browser',
    format: 'iife',
    target: 'es2022',
    minify: true,
    jsx: 'automatic',
    define: {
      'process.env.NODE_ENV': '"production"',
    },
    logLevel: 'info',
  });

  const jsFile = result.outputFiles.find((f) => f.path.endsWith('.js'));
  const cssFile = result.outputFiles.find((f) => f.path.endsWith('.css'));
  if (!jsFile) throw new Error('esbuild did not produce app JS bundle');

  const safeJs = jsFile.text.replace(/<\/script>/gi, '<\\/script>');
  const safeCss = cssFile ? cssFile.text.replace(/<\/style>/gi, '<\\/style>') : '';

  const template = fs.readFileSync(path.join(ROOT, 'app', 'index.html'), 'utf8');
  const html = template
    .replace('<!-- __INLINE_CSS__ -->', () => (safeCss ? `<style>\n${safeCss}\n</style>` : ''))
    .replace('<!-- __INLINE_JS__ -->', () => `<script>\n${safeJs}\n</script>`);

  const scriptMatch = html.match(/<script>([\s\S]*)<\/script>/);
  if (!scriptMatch) {
    throw new Error('Failed to locate inlined <script> in dist/app.html');
  }
  const jsPayload = scriptMatch[1];
  if (jsPayload.includes('<!doctype html>') || jsPayload.includes('<!-- __INLINE_JS__ -->')) {
    throw new Error('Template placeholder corruption detected in inlined <script>');
  }
  new vm.Script(jsPayload, { filename: 'dist/app.html' });

  const byteLen = Buffer.byteLength(html, 'utf8');
  if (byteLen > MAX_APP_HTML_BYTES) {
    throw new Error(`dist/app.html exceeds 10 MiB limit (${(byteLen / 1024 / 1024).toFixed(2)} MiB)`);
  }

  const outPath = path.join(DIST, 'app.html');
  fs.writeFileSync(outPath, html, 'utf8');
  console.log(`Built dist/app.html (${(byteLen / 1024).toFixed(1)} KiB)`);
}

function copyWebWallGL() {
  const srcDir = path.join(ROOT, 'node_modules', 'webwallgl');
  const dstDir = path.join(DIST, 'webwallgl');
  if (fs.existsSync(dstDir)) {
    fs.rmSync(dstDir, { recursive: true, force: true });
  }
  fs.mkdirSync(dstDir, { recursive: true });

  for (const file of ['webwallgl.mjs', 'webwallgl.global.min.js', 'LICENSE']) {
    const fp = path.join(srcDir, file);
    if (fs.existsSync(fp)) fs.copyFileSync(fp, path.join(dstDir, file));
  }
  const chunksDir = path.join(srcDir, 'chunks');
  if (fs.existsSync(chunksDir)) {
    copyDirRecursive(chunksDir, path.join(dstDir, 'chunks'));
  }
  console.log('Copied webwallgl browser runtime to dist/webwallgl/');
}

function writeBuildManifest() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const webwallPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules', 'webwallgl', 'package.json'), 'utf8'));

  const sourceFiles = [
    ...listTrackedFiles('server'),
    ...listTrackedFiles('app/src'),
    'app/index.html',
    ...listTrackedFiles('injector'),
    ...listTrackedFiles('daemon'),
    'scripts/build.mjs',
    'scripts/start-bg.mjs',
    'scripts/live-watcher.mjs',
    'sidecars/daemon/main.mjs',
    'sidecars/daemon/sidecar.json',
    'package.json',
  ].sort();

  const sources = {};
  for (const rel of sourceFiles) {
    const abs = path.join(ROOT, rel);
    if (fs.existsSync(abs)) sources[rel] = sha256File(abs);
  }

  const artifactFiles = [
    'dist/server.mjs',
    'dist/app.html',
    'dist/daemon.mjs',
    'dist/remove.mjs',
    'dist/start-bg.mjs',
    'dist/live-watcher.mjs',
    'dist/client-runtime.js',
  ];
  const artifacts = {};
  for (const rel of artifactFiles) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) throw new Error(`Missing built artifact: ${rel}`);
    artifacts[rel] = sha256File(abs);
  }

  const manifest = {
    version: pkg.version,
    webwallglVersion: webwallPkg.version,
    builtAt: new Date().toISOString(),
    sources,
    artifacts,
  };
  fs.writeFileSync(path.join(DIST, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(`Wrote dist/manifest.json (${Object.keys(sources).length} sources, ${Object.keys(artifacts).length} artifacts, webwallgl=${webwallPkg.version})`);
}

async function main() {
  fs.mkdirSync(DIST, { recursive: true });
  await buildServer();
  await buildLiveBundles();
  await buildApp();
  copyWebWallGL();
  writeBuildManifest();
  console.log('Build complete.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
