import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function resolveDevToolsPortFile(options = {}) {
  const { platform = process.platform, env = process.env, homedir = os.homedir() } = options;
  if (env.AGY_CDP_PORT_FILE) return env.AGY_CDP_PORT_FILE;
  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(homedir, 'AppData', 'Roaming');
    return path.join(appData, 'Antigravity', 'DevToolsActivePort');
  }
  if (platform === 'darwin') {
    return path.join(homedir, 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort');
  }
  const xdg = env.XDG_CONFIG_HOME || path.join(homedir, '.config');
  return path.join(xdg, 'Antigravity', 'DevToolsActivePort');
}

export function readPortFromFile(portFile) {
  if (!portFile || !fs.existsSync(portFile)) return null;
  try {
    const firstLine = fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0]?.trim() || '';
    const port = Number(firstLine);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
    return port;
  } catch {
    return null;
  }
}

export function isEligibleAntigravityPage(target) {
  if (!target || target.type !== 'page' || !target.webSocketDebuggerUrl) return false;
  const url = String(target.url || '').trim();
  const title = String(target.title || '').trim();
  if (!url) return false;
  const low = url.toLowerCase();
  if (
    low.startsWith('devtools://')
    || low.startsWith('data:')
    || low.startsWith('about:')
    || low.startsWith('chrome:')
    || low.startsWith('chrome-extension:')
    || low.startsWith('edge:')
    || low.startsWith('blob:')
    || low.startsWith('plugin:')
  ) {
    return false;
  }
  if (/^(?:untitled|launchpad)$/i.test(title) || /\/launchpad(?:\.html)?(?:[?#]|$)/i.test(low)) {
    return false;
  }
  if (low.startsWith('vscode-file://') || low.startsWith('app://')) return true;
  if (low.startsWith('file://')) {
    return /workbench|antigravity/i.test(low) || /\bantigravity\b/i.test(title);
  }
  const m = /^(https?):\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(\/[^?#]*)?(?:[?#]|$)/i.exec(url);
  if (!m) return false;
  const pathname = (m[3] || '/').toLowerCase();
  if (/^\/(?:viewer|sandbox|stream|api)(?:\/|$)/.test(pathname)) return false;
  return true;
}

export async function probeCdpPort(port, timeoutMs = 2000) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const info = await res.json();
    return info && typeof info === 'object' ? { port, info } : null;
  } catch {
    return null;
  }
}

export async function discoverActiveCdpPort(options = {}) {
  const portFile = resolveDevToolsPortFile(options);
  const fromFile = readPortFromFile(portFile);
  if (fromFile) {
    const probed = await probeCdpPort(fromFile);
    if (probed) return probed;
  }
  for (const fallback of [9222, 9223, 9229]) {
    const probed = await probeCdpPort(fallback, 800);
    if (probed) return probed;
  }
  return null;
}

export async function listEligiblePages(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`, {
    signal: AbortSignal.timeout(2500),
  });
  if (!res.ok) throw new Error(`CDP /json/list failed (${res.status})`);
  const targets = await res.json();
  if (!Array.isArray(targets)) return [];
  return targets.filter(isEligibleAntigravityPage);
}

export class CdpSession {
  constructor(ws, targetId) {
    this.ws = ws;
    this.targetId = targetId || '';
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.closed = false;
    this.onClose = null;

    ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (msg.method) {
        const cbs = this.listeners.get(msg.method);
        if (cbs) {
          for (const fn of cbs) {
            try { fn(msg.params); } catch {}
          }
        }
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) {
          entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        } else {
          entry.resolve(msg.result);
        }
      }
    });

    const handleClose = () => {
      if (this.closed) return;
      this.closed = true;
      for (const entry of this.pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(new Error('CDP session closed'));
      }
      this.pending.clear();
      if (typeof this.onClose === 'function') this.onClose();
    };

    ws.addEventListener('close', handleClose);
    ws.addEventListener('error', handleClose);
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(fn);
    return () => this.listeners.get(method)?.delete(fn);
  }

  send(method, params = {}, timeoutMs = 8000) {
    if (this.closed) return Promise.reject(new Error('CDP session is closed'));
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP timeout on ${method}`));
        }
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try { this.ws.close(); } catch {}
  }
}

export async function connectCdpTarget(wsUrl, targetId = '', timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => {
      try { ws.close(); } catch {}
      reject(new Error('CDP WebSocket connect timeout'));
    }, timeoutMs);

    ws.addEventListener('open', () => {
      clearTimeout(timer);
      resolve(new CdpSession(ws, targetId));
    }, { once: true });

    ws.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('CDP WebSocket connect error'));
    }, { once: true });
  });
}
