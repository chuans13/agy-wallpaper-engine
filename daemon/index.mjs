import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startLiveDaemon } from './runtime.mjs';

export { isProcessAlive, probeLiveDaemon, startLiveDaemon } from './runtime.mjs';

const __filename = fileURLToPath(import.meta.url);

// Run as CLI entrypoint when invoked directly
const isDirect = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isDirect) {
  startLiveDaemon().then((daemon) => {
    console.log(`[agy-we-live] daemon running | origin=${daemon.mediaOrigin.origin} | wallpapers=${daemon.inventory.itemsByToken.size} | attached=${daemon.attached.size}`);
    const onSig = () => {
      daemon.close(true).finally(() => process.exit(0));
    };
    process.on('SIGINT', onSig);
    process.on('SIGTERM', onSig);
  }).catch((err) => {
    console.error('[agy-we-live] fatal:', err?.stack || err);
    process.exit(1);
  });
}
