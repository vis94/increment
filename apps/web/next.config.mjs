/** @type {import('next').NextConfig} */
import { withSentryConfig } from '@sentry/nextjs';

// The browser talks to our NestJS API through a same-origin /api/* rewrite — no CORS, no
// exposed API origin, and the same shape locally (API on :3000) and on Vercel (API_URL set
// to the Render/Fly service). Server components fetch API_URL directly (see src/lib/api.ts).
const API_URL = process.env.API_URL ?? 'http://localhost:3000';

const nextConfig = {
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${API_URL}/:path*` }];
  },
};

// Sentry wrapping is inert at runtime without the DSN; at build time it only uploads source maps
// when SENTRY_AUTH_TOKEN is present (deferred follow-up) — otherwise it no-ops, so the build is
// unaffected when unconfigured.
export default withSentryConfig(nextConfig, {
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  authToken: process.env.SENTRY_AUTH_TOKEN,
  silent: !process.env.CI,
});
