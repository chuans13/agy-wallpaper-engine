import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps/app-with-deps';
import { StudioApp } from './App';
import type { StudioBootstrap } from './types';
import './styles.css';

class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 20, color: '#f87171', fontFamily: 'sans-serif' }}>
          <h3>Wallpaper Engine Studio 渲染出错</h3>
          <pre style={{ whiteSpace: 'pre-wrap' }}>{this.state.error.stack || this.state.error.message}</pre>
        </div>
      );
    }
    return this.props.children;
  }
}

const Root: React.FC = () => {
  const [appClient, setAppClient] = useState<App | null>(null);
  const [bootstrap, setBootstrap] = useState<StudioBootstrap | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onWindowError = (ev: ErrorEvent) => {
      setError((prev) => prev || ev.error?.stack || ev.message || '未知运行时错误');
    };
    const onUnhandled = (ev: PromiseRejectionEvent) => {
      const reason = ev.reason;
      const msg = reason instanceof Error ? (reason.stack || reason.message) : String(reason);
      setError((prev) => prev || msg);
    };
    window.addEventListener('error', onWindowError);
    window.addEventListener('unhandledrejection', onUnhandled);

    const app = new App({ name: 'Wallpaper Engine Studio', version: '0.1.0' }, {});

    // Register handlers BEFORE connect() so initial toolresult is never missed
    app.ontoolresult = (result) => {
      if (result && result.structuredContent) {
        setBootstrap(result.structuredContent as unknown as StudioBootstrap);
      }
    };

    app.onhostcontextchanged = (ctx) => {
      if (ctx.theme) applyDocumentTheme(ctx.theme);
      if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    };

    app.connect()
      .then(() => {
        const ctx = app.getHostContext();
        if (ctx?.theme) applyDocumentTheme(ctx.theme);
        if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
        setAppClient(app);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : String(err));
      });

    return () => {
      window.removeEventListener('error', onWindowError);
      window.removeEventListener('unhandledrejection', onUnhandled);
    };
  }, []);

  if (error) {
    return (
      <div style={{ padding: 20, color: '#f87171' }}>
        <h3>Wallpaper Engine Studio 连接失败</h3>
        <pre style={{ whiteSpace: 'pre-wrap' }}>{error}</pre>
      </div>
    );
  }

  if (!appClient) {
    return (
      <div style={{ padding: 24, textAlign: 'center', opacity: 0.75 }}>
        正在连接 Antigravity 宿主…
      </div>
    );
  }

  return <StudioApp appClient={appClient} initialBootstrap={bootstrap} />;
};

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(
    <ErrorBoundary>
      <Root />
    </ErrorBoundary>,
  );
}
