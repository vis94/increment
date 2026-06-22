'use client';

import { useEffect } from 'react';
import * as Sentry from '@sentry/nextjs';
import { isChunkLoadError, maybeReloadForChunk } from '@/lib/chunk-recovery';

// App-wide error boundary (covers every surface — buyer, studio, legacy — including their root
// layouts), and the ultimate fallback below the per-segment error.tsx boundaries. Main job: recover
// gracefully from STALE CHUNK errors after a deploy (see lib/chunk-recovery). global-error must
// render its own <html>/<body> (it replaces the root layout).
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const isChunkError = isChunkLoadError(error);

  useEffect(() => {
    // Report root-level render errors to Sentry (no-op without the DSN). Skip stale-chunk errors —
    // those are an expected post-deploy condition we self-heal via reload, not a real bug.
    if (!isChunkError) Sentry.captureException(error);
    console.error('App error:', error);
    maybeReloadForChunk(error);
  }, [error, isChunkError]);

  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'oklch(0.12 0.008 260)',
          color: 'oklch(0.98 0.005 260)',
          fontFamily:
            'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
        }}
      >
        <div style={{ maxWidth: 360, padding: 24, textAlign: 'center' }}>
          <h2 style={{ fontSize: 18, fontWeight: 700, margin: 0 }}>
            {isChunkError ? 'Updating to the latest version…' : 'Something went wrong'}
          </h2>
          <p style={{ marginTop: 8, fontSize: 14, color: 'oklch(0.62 0.01 260)' }}>
            {isChunkError
              ? 'A new version was just released. Reloading to pick it up.'
              : 'This is usually a transient glitch — try again.'}
          </p>
          <button
            onClick={() => (isChunkError ? window.location.reload() : reset())}
            style={{
              marginTop: 20,
              padding: '10px 18px',
              fontSize: 14,
              fontWeight: 700,
              borderRadius: 10,
              border: 'none',
              cursor: 'pointer',
              background: 'oklch(0.84 0.19 130)',
              color: 'oklch(0.2 0.04 130)',
            }}
          >
            {isChunkError ? 'Reload' : 'Try again'}
          </button>
        </div>
      </body>
    </html>
  );
}
