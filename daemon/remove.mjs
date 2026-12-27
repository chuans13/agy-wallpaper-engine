import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connectCdpTarget, discoverActiveCdpPort, listEligiblePages } from '../injector/cdp.mjs';
import { TEARDOWN_EXPR } from '../injector/host-probe.mjs';

const dataDir = path.join(os.homedir(), '.gemini', 'config', 'plugin-data', 'agy-wallpaper-engine');
const daemonFile = path.join(dataDir, 'daemon.json');

async function main() {
  let stoppedViaApi = false;

  if (fs.existsSync(daemonFile)) {
    try {
      const info = JSON.parse(fs.readFileSync(daemonFile, 'utf8'));
      if (info.mediaOrigin && info.sessionToken) {
        const headers = { 'Content-Type': 'application/json' };
        if (info.controlToken) headers['X-AGY-WE-Control'] = info.controlToken;
        const res = await fetch(`${info.mediaOrigin}/${info.sessionToken}/api/teardown`, {
          method: 'POST',
          headers,
          body: '{}',
          signal: AbortSignal.timeout(2500),
        });
        if (res.ok) {
          stoppedViaApi = true;
          console.log('[agy-we-live] requested graceful daemon teardown');
          await new Promise((r) => setTimeout(r, 350));
        }
      }
      if (!stoppedViaApi && info.pid && info.pid !== process.pid) {
        try { process.kill(info.pid); } catch {}
      }
    } catch {}
    try {
      if (fs.existsSync(daemonFile)) fs.unlinkSync(daemonFile);
    } catch {}
  }

  // Fallback sweep directly over CDP in case daemon had already exited without cleanup
  const found = await discoverActiveCdpPort();
  if (found) {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(
        path.join(dataDir, 'teardown-host.json'),
        JSON.stringify({ cdpPort: found.port, at: Date.now() }),
        'utf8',
      );
    } catch {}
    const pages = await listEligiblePages(found.port).catch(() => []);
    for (const p of pages) {
      try {
        const session = await connectCdpTarget(p.webSocketDebuggerUrl, p.id);
        const res = await session.send('Runtime.evaluate', {
          expression: TEARDOWN_EXPR,
          returnByValue: true,
        });
        session.close();
        console.log(`[agy-we-live] swept target ${p.id.slice(0, 8)}:`, JSON.stringify(res?.result?.value));
      } catch {}
    }
  }
  console.log('[agy-we-live] Antigravity window restored to stock.');
}

main().catch((err) => {
  console.error('[agy-we-live] remove failed:', err);
  process.exit(1);
});
