import * as Sentry from '@sentry/nextjs';
import { sentryTracesSampleRate } from './lib/sentry-sample-rate';

// Sentry for the browser (Next 15.3 client instrumentation hook). No-op without the DSN.
if (process.env.NEXT_PUBLIC_SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
    environment: process.env.NODE_ENV,
    release: process.env.NEXT_PUBLIC_SENTRY_RELEASE ?? process.env.VERCEL_GIT_COMMIT_SHA,
    tracesSampleRate: sentryTracesSampleRate(),
    sendDefaultPii: false,
  });
}

// Required by @sentry/nextjs to trace App Router client-side navigations.
export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
