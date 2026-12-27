import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const INJECTED_CLIENT_VERSION = '2.1.0';

function readClientRuntimeSource() {
  const candidates = [
    path.join(__dirname, 'client-runtime.js'),
    path.join(__dirname, '..', 'injector', 'client-runtime.js'),
  ];
  for (const fp of candidates) {
    if (fs.existsSync(fp)) return fs.readFileSync(fp, 'utf8');
  }
  throw new Error(`client-runtime.js not found in: ${candidates.join(', ')}`);
}

/**
 * Build the self-contained client injection script with the active loopback API base
 * and privileged control token embedded ONLY for the host page.
 */
export function buildInjectedClientScript({ apiBase, controlToken = '' }) {
  const raw = readClientRuntimeSource();
  const configJson = JSON.stringify({
    version: INJECTED_CLIENT_VERSION,
    apiBase: String(apiBase).replace(/\/+$/, ''),
    controlToken: String(controlToken || ''),
  });
  return `/* agy-wallpaper-engine v${INJECTED_CLIENT_VERSION} */\n;(function(__AGY_WE_BOOT__){\n${raw}\n})(${configJson});\n`;
}
