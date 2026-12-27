import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function collectJsFiles(relDir) {
  const abs = path.join(ROOT, relDir);
  if (!fs.existsSync(abs)) return [];
  const files = [];
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    const rel = path.join(relDir, entry.name);
    if (entry.isDirectory()) files.push(...collectJsFiles(rel));
    else if (entry.isFile() && /\.(mjs|js)$/i.test(entry.name)) files.push(rel);
  }
  return files.sort();
}

function runSyntaxCheck() {
  const files = [
    ...collectJsFiles('server'),
    ...collectJsFiles('daemon'),
    ...collectJsFiles('injector'),
    ...collectJsFiles('scripts'),
    ...collectJsFiles('test'),
  ];
  for (const rel of files) {
    const abs = path.join(ROOT, rel);
    if (path.basename(rel) === 'client-runtime.js') {
      const code = fs.readFileSync(abs, 'utf8');
      new vm.Script(`(function(__AGY_WE_BOOT__){\n${code}\n})`, { filename: rel });
    } else {
      execFileSync(process.execPath, ['--check', abs], { stdio: 'inherit' });
    }
  }
  console.log(`[verify] syntax ok (${files.length} files)`);
}

function runTypecheck() {
  const tscBin = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
  execFileSync(process.execPath, [tscBin, '--noEmit'], { cwd: ROOT, stdio: 'inherit' });
  console.log('[verify] typecheck ok');
}

function runBuild() {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build.mjs')], { cwd: ROOT, stdio: 'inherit' });
  console.log('[verify] build ok');
}

function verifyManifestFreshness() {
  const manifestPath = path.join(ROOT, 'dist', 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error('dist/manifest.json missing. Run npm.cmd run build first.');
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const mismatches = [];

  for (const [rel, expected] of Object.entries(manifest.sources || {})) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) {
      mismatches.push(`missing source: ${rel}`);
      continue;
    }
    const actual = sha256File(abs);
    if (actual !== expected) mismatches.push(`stale source hash: ${rel}`);
  }
  for (const [rel, expected] of Object.entries(manifest.artifacts || {})) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) {
      mismatches.push(`missing artifact: ${rel}`);
      continue;
    }
    const actual = sha256File(abs);
    if (actual !== expected) mismatches.push(`stale artifact hash: ${rel}`);
  }
  if (mismatches.length > 0) {
    throw new Error(`Build freshness check failed:\n  - ${mismatches.join('\n  - ')}`);
  }
  console.log(`[verify] manifest freshness ok (${Object.keys(manifest.sources || {}).length} sources, ${Object.keys(manifest.artifacts || {}).length} artifacts)`);
}

function runTests() {
  const testDir = path.join(ROOT, 'test');
  const testFiles = fs.readdirSync(testDir)
    .filter((f) => f.endsWith('.test.mjs'))
    .sort()
    .map((f) => path.join(testDir, f));
  execFileSync(process.execPath, ['--test', ...testFiles], { cwd: ROOT, stdio: 'inherit' });
  console.log(`[verify] tests ok (${testFiles.length} files)`);
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--syntax-only')) {
    runSyntaxCheck();
    return;
  }
  if (args.includes('--freshness-only')) {
    verifyManifestFreshness();
    return;
  }
  runSyntaxCheck();
  runTypecheck();
  runBuild();
  verifyManifestFreshness();
  runTests();
  console.log('[verify] ALL CHECKS PASSED');
}

main();
