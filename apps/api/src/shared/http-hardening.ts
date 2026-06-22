import helmet from 'helmet';
import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';

// Phase 9.0 — HTTP edge hardening applied at bootstrap. Factored out of main.ts so the same
// config can be exercised by an e2e regression test (the Stripe-webhook raw-body path, HR-5,
// is the one thing these changes must not break).
//
// NOTE: app-level config is a defense layer, not the DDoS control — that's the edge WAF
// (Cloudflare, 9.0c). This covers headers, CORS, request size, and trusting the proxy chain.
export function configureHardening(app: NestExpressApplication): void {
  // Trust the proxy in front of us so `req.ip` / X-Forwarded-For reflect the real client (Render
  // today, Cloudflare→Render later) instead of the proxy. Spoof-resistant: trust a fixed number
  // of hops, not `true`. Default 1 (Render's single proxy); bump to 2 once Cloudflare fronts it.
  // A malformed value must NOT silently degrade to logging the proxy IP (which would break
  // per-client rate-limiting/forensics), so reject non-integers and fall back to 1 with a warning.
  const trust = process.env.TRUST_PROXY_HOPS;
  let trustProxyHops = 1;
  if (trust !== undefined) {
    if (/^\d+$/.test(trust)) {
      trustProxyHops = Number(trust);
    } else {
      new Logger('Hardening').warn(
        `Ignoring invalid TRUST_PROXY_HOPS="${trust}" (expected a non-negative integer); defaulting to 1`,
      );
    }
  }
  app.set('trust proxy', trustProxyHops);

  // Security headers. crossOriginResourcePolicy is relaxed to 'cross-origin' so the buyer/Studio
  // web app (a different origin) can still load any API-served asset (e.g. local-dev /uploads;
  // in prod images come from GCS, not the API). The rest stay at helmet defaults (HSTS,
  // X-Content-Type-Options: nosniff, frameguard, hidePoweredBy, …).
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));

  // CORS allowlist. The web app normally calls the API same-origin via its /api/* proxy, so CORS
  // is OFF by default (same-origin only — the safest posture). Set CORS_ORIGINS (comma-separated)
  // to permit specific cross-origin callers; never reflect arbitrary origins.
  const origins = (process.env.CORS_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  if (origins.length > 0) {
    app.enableCors({ origin: origins, credentials: true });
  }

  // Request body-size limit (anti-abuse). Preserves the raw body captured by `rawBody: true`
  // (NestFactory), which the Stripe webhook signature check reads (HR-5). Default 1mb — ample
  // for webhooks/JSON, far below a memory-exhaustion payload.
  const limit = process.env.BODY_LIMIT ?? '1mb';
  app.useBodyParser('json', { limit });
  app.useBodyParser('urlencoded', { extended: true, limit });
}
