import * as Sentry from '@sentry/nextjs';
import { sentryTracesSampleRate } from './lib/sentry-sample-rate';

// Sentry for the Next.js edge runtime (middleware.ts runs here). No-op without the DSN.
if (process.env.NEXT_PUBLIC_SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
    environment: process.env.NODE_ENV,
    release: process.env.NEXT_PUBLIC_SENTRY_RELEASE ?? process.env.VERCEL_GIT_COMMIT_SHA,
    tracesSampleRate: sentryTracesSampleRate(),
    sendDefaultPii: false,
  });
}
