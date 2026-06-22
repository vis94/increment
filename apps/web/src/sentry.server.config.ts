import * as Sentry from '@sentry/nextjs';

// Sentry for the Next.js server runtime (App Router server components / route handlers).
// No-op without the DSN — same seam pattern as the API. The DSN is the public client DSN
// (not a secret); it's deliberately the only Sentry config the web app needs to start reporting.
if (process.env.NEXT_PUBLIC_SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
    environment: process.env.NODE_ENV,
    release: process.env.NEXT_PUBLIC_SENTRY_RELEASE ?? process.env.VERCEL_GIT_COMMIT_SHA,
    tracesSampleRate: Number(process.env.NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE ?? '0.1'),
    sendDefaultPii: false, // money + PII app — don't auto-attach request data
  });
}
