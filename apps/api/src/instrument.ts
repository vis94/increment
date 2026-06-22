import * as Sentry from '@sentry/node';

// Phase 9.0 — Sentry error tracking + sampled tracing. This module is imported FIRST in both
// entrypoints (main.ts, worker.ts), before NestFactory / any http/express/pg module, so Sentry's
// auto-instrumentation can patch the runtime. It's a no-op when SENTRY_DSN is unset (dev/tests) —
// the same seam pattern as Clerk/Stripe/KMS. `dotenv/config` must run before this (it reads
// process.env at import time).
const dsn = process.env.SENTRY_DSN;

if (dsn) {
  Sentry.init({
    dsn,
    environment: process.env.NODE_ENV ?? 'development',
    // Tie events to the deployed commit so Sentry suspect-commits (GitHub integration) lights up.
    release: process.env.SENTRY_RELEASE ?? process.env.RENDER_GIT_COMMIT,
    // Sampled distributed tracing — cheap at our scale; tune via env without a redeploy of code.
    tracesSampleRate: Number(process.env.SENTRY_TRACES_SAMPLE_RATE ?? '0.1'),
    // This app handles money + PII: never auto-attach request bodies/headers/cookies/IP to events.
    sendDefaultPii: false,
  });
  // eslint-disable-next-line no-console
  console.log(`[Sentry] initialized (env=${process.env.NODE_ENV ?? 'development'})`);
}

export const sentryEnabled = Boolean(dsn);
