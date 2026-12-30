const HOST_PROBE_EXPR = `(() => {
  const shell = document.querySelector('.agy-shell');
  const root = document.getElementById('root');
  const sidebar = document.querySelector('[data-testid="sidebar-split"]');
  const mainBody = document.querySelector('[data-main-content-body]');
  return {
    ok: Boolean(shell && root),
    hasShell: Boolean(shell),
    hasRoot: Boolean(root),
    hasSidebar: Boolean(sidebar),
    hasMainBody: Boolean(mainBody),
    theme: document.body.classList.contains('theme-light') ? 'light' : 'dark',
    origin: location.origin,
    alreadyMounted: Boolean(window.__agyWeState && window.__agyWeState.mounted),
    mountedVersion: window.__agyWeState ? window.__agyWeState.version : null,
    mountedOrigin: window.__agyWeState ? window.__agyWeState.apiBase : null,
  };
})()`;

export async function probeHostWindow(session) {
  const res = await session.send('Runtime.evaluate', {
    expression: HOST_PROBE_EXPR,
    returnByValue: true,
    awaitPromise: false,
  });
  if (res?.exceptionDetails) {
    return { ok: false, error: res.exceptionDetails.text || 'Probe exception' };
  }
  return res?.result?.value || { ok: false, error: 'Empty probe result' };
}

export const TEARDOWN_EXPR = `(() => {
  if (typeof window.__agyWeTeardown === 'function') {
    window.__agyWeTeardown();
    return { removed: true };
  }
  const ids = ['agy-we-stage', 'agy-we-style', 'agy-we-ui-root'];
  let count = 0;
  for (const id of ids) {
    const el = document.getElementById(id);
    if (el) { el.remove(); count += 1; }
  }
  document.documentElement.removeAttribute('data-agy-we');
  document.documentElement.removeAttribute('data-agy-we-peek');
  document.documentElement.removeAttribute('data-agy-we-theme');
  document.documentElement.removeAttribute('data-agy-we-sb-scrolled');
  document.documentElement.removeAttribute('data-agy-we-hole');
  return { removed: count > 0 };
})()`;
