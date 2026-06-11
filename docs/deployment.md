# Deployment (managed split — ADR-010)

Single US region. Postgres is the single primary writer (INV-2); reads scale via replicas.

```
┌─────────────┐      ┌──────────────────────┐      ┌─────────────────┐
│  Vercel     │ ───► │  API (NestJS)        │ ───► │ Managed Postgres │
│  Next.js    │      │  Render/Fly (Docker) │      │ (Neon / RDS)     │
│  (web, CDN) │      └──────────────────────┘      └─────────────────┘
└─────────────┘      ┌──────────────────────┐              ▲
                     │  Worker (pg-boss)    │ ─────────────┘
                     │  Render/Fly (Docker) │      ┌─────────────────┐
                     └──────────────────────┘ ───► │ Managed Redis    │
                                                    │ (cache/hot-path) │
                                                    └─────────────────┘
```

## Components

- **Web** — Next.js on **Vercel** (CDN + SSR for public event pages). Added in Phase 3;
  Vercel project + `apps/web` config land then.
- **API + Worker** — one Docker image (`apps/api/Dockerfile`), two services on **Render**
  (or Fly.io). API runs `node dist/main.js`; worker runs `node dist/worker.js`. See
  `render.yaml`.
- **Postgres** — managed (Neon or RDS). Single writer; read replicas added under load.
- **Redis** — managed; caching and the future hot-event inventory path (ADR-003), not the
  inventory source of truth.

## Migrations (expand/contract)

Run as a **pre-deploy step** (`node dist/db/migrate.js`, wired in `render.yaml`). Every
migration must be backward-compatible with the currently-running version so a rollout (or
rollback) never breaks live traffic: add columns/tables first (expand), deploy code that
uses them, then remove the old shape in a later release (contract). Locally use
`npm run db:generate` / `db:migrate` (drizzle-kit).

## Health checks

- `/healthz` — liveness (process up). `/readyz` — readiness (primary DB reachable; returns
  503 when not). Render uses `/readyz` as the health gate.

## Secrets

Never commit secrets (`.gitignore` covers `.env*`). `apps/api/.env.example` is the contract.
Provide via the platform's secret store: `DATABASE_URL`, `REDIS_URL`, and (later phases)
`STRIPE_SECRET_KEY` + `STRIPE_WEBHOOK_SECRET`, `CLERK_SECRET_KEY`, the ticket-signing key
**reference** (the private key lives in KMS — HR-8), and an error-tracking DSN.

## What needs your action (cloud accounts)

This repo contains the deploy *config*; provisioning needs your accounts:
1. Create Vercel, Render (or Fly.io), and managed-Postgres (Neon/RDS) accounts.
2. Connect the repo; Render reads `render.yaml`. Set secrets in each platform.
3. Stand up a **staging** environment first; verify `/readyz` green and migrations applied.

> The `Dockerfile` and `render.yaml` are not buildable in the local dev environment (no
> Docker); validate them on the first cloud build.
