import * as Sentry from '@sentry/nextjs';

// Next.js server/edge instrumentation hook. Loads the right Sentry init per runtime; no-op
// without the DSN. `onRequestError` reports uncaught errors from App Router server code.
export async function register() {
  if (!process.env.NEXT_PUBLIC_SENTRY_DSN) return;
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    await import('./sentry.server.config');
  }
  if (process.env.NEXT_RUNTIME === 'edge') {
    await import('./sentry.edge.config');
  }
}

export const onRequestError = Sentry.captureRequestError;
