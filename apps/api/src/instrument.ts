import * as Sentry from '@sentry/node';

// Phase 9.0 — Sentry error tracking + sampled tracing. This module is imported FIRST in both
// entrypoints (main.ts, worker.ts), before NestFactory / any http/express/pg module, so Sentry's
// auto-instrumentation can patch the runtime. It's a no-op when SENTRY_DSN is unset (dev/tests) —
// the same seam pattern as Clerk/Stripe/KMS. `dotenv/config` must run before this (it reads
// process.env at import time).
const dsn = process.env.SENTRY_DSN;

// A malformed SENTRY_TRACES_SAMPLE_RATE (e.g. a typo) must not silently disable tracing — Sentry
// treats NaN/out-of-range as "never sample". Fall back to the default 0.1 instead.
function parseSampleRate(raw: string | undefined): number {
  const n = Number(raw ?? '0.1');
  return Number.isFinite(n) && n >= 0 && n <= 1 ? n : 0.1;
}

if (dsn) {
  Sentry.init({
    dsn,
    environment: process.env.NODE_ENV ?? 'development',
    // Tie events to the deployed commit so Sentry suspect-commits (GitHub integration) lights up.
    release: process.env.SENTRY_RELEASE ?? process.env.RENDER_GIT_COMMIT,
    // Sampled distributed tracing — cheap at our scale; tune via env without a redeploy of code.
    tracesSampleRate: parseSampleRate(process.env.SENTRY_TRACES_SAMPLE_RATE),
    // This app handles money + PII: never auto-attach request bodies/headers/cookies/IP to events.
    sendDefaultPii: false,
  });
  // eslint-disable-next-line no-console
  console.log(`[Sentry] initialized (env=${process.env.NODE_ENV ?? 'development'})`);
}

export const sentryEnabled = Boolean(dsn);
