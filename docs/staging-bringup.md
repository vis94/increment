# Staging bring-up runbook (Phase 0 deploy + Phase 2 webhook verification)

Goal: a deployed staging environment on Render (API + worker + managed Postgres + Redis),
then a live end-to-end checkout including a **real signed Stripe webhook**. This closes the
open Phase 0 deploy item and Phase 2's "live webhook" exit criterion in one pass.

Topology is per [deployment.md](deployment.md) (ADR-010). Config lives in
[`render.yaml`](../render.yaml) (blueprint) and [`apps/api/Dockerfile`](../apps/api/Dockerfile).
The Dockerfile/blueprint have never been built (no local Docker) — first cloud build validates them.

## Who does what

**You (account/auth steps I can't do):**
1. **Create a GitHub repo** (private is fine) and add it as the remote:
   `git remote add origin git@github.com:<you>/increment.git`
   Then tell me, and I'll push the branch (or merge to `main` first — your call).
2. **Create a Render account** and connect that GitHub repo.
3. In Render: **New → Blueprint**, pick the repo/branch → it reads `render.yaml` and provisions
   `increment-api`, `increment-worker`, `increment-redis`, `increment-db`.
4. **Set the secret env vars** (Render dashboard → each service → Environment; they're `sync: false`):
   - `CLERK_SECRET_KEY` = your `sk_test_…` (Clerk)
   - `STRIPE_SECRET_KEY` = your `sk_test_…` (Stripe)
   - (`STRIPE_WEBHOOK_SECRET` comes in step 7 — leave unset for the first deploy)
5. **Deploy.** The `preDeployCommand` (`node dist/db/migrate.js`) applies migrations before the
   new version takes traffic (expand/contract). Health gate is `/readyz`.
6. Once the API is live, grab its URL (e.g. `https://increment-api.onrender.com`).
7. **Stripe Dashboard → Developers → Webhooks → Add endpoint**:
   - URL: `https://<api-url>/webhooks/stripe`
   - Events: `payment_intent.succeeded`, `payment_intent.payment_failed`
   - Copy the signing secret (`whsec_…`) → set `STRIPE_WEBHOOK_SECRET` in Render → redeploy.

**Me (once the above is up):**
- Verify `/healthz` + `/readyz` are green and migrations applied.
- Seed a test org/event/ticket-type with inventory (`npm run seed` covers RBAC; I'll add a
  catalog seed for a buyable event).
- Drive the saga against staging: `POST /holds` → `POST /orders` (get `client_secret`) →
  confirm the PaymentIntent with a test card → confirm the **real webhook** lands and the order
  flips to `PAID`, inventory moves held→sold, and the outbox jobs are enqueued.
- Confirm a duplicate webhook delivery is a no-op (F6) and a declined card keeps the hold (F4).

## Notes

- **Branch:** Phase 2 is on `phase-2-checkout-saga` (stacked on `main`). Render deploys a chosen
  branch; decide whether to deploy that branch directly or merge to `main` first.
- **Cost:** `plan: standard` services + Postgres are paid tiers. Drop to `starter`/free tiers for
  a pure staging trial if you prefer (edit `render.yaml`).
- **Migrations on a fresh DB:** the runner applies `0000` (baseline) and `0001` (Phase 2 tables/
  columns) in order. No manual SQL needed.
