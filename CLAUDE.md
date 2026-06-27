# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

**Increment** — a self-serve, multi-tenant **event ticketing platform** (Eventbrite-style,
built to grow toward festival-scale onsales). This is **production software handling real
money and PII**, with committed paying customers. Correctness and money-safety outrank speed.

**`docs/architecture.md` is the canonical source of truth** — 12 ADRs, 9 invariants
(`INV-*`), 8 hard rules (`HR-*`), the bounded contexts (§4), and the detailed checkout saga
(§7). **Read it before changing anything.** `docs/deployment.md` covers the cloud topology.
The full phased roadmap lives in the plan file (see "Roadmap & status" below).

## Non-negotiables (do not violate — flag instead)

These are enforced as invariants/hard rules in `docs/architecture.md` §10. The ones most
easily broken by accident:

- **INV-1** — Inventory is decremented at the **HELD** transition, never at payment. The DB
  enforces this with a `CHECK (sold + held <= total)` on `ticket_inventory`. Never decrement
  inventory at payment time.
- **HR-1 / HR-7** — The **Stripe SDK may be imported only in `modules/settlement`**; the
  **Clerk SDK only in `modules/identity`**. Everything else goes through the
  `SettlementProvider` / `IdentityProvider` interfaces. CI import-lint
  (`.dependency-cruiser.cjs`) fails the build on violations. (**Stripe Tax** counts as the
  Stripe SDK — ADR-011 sales-tax calc/collect stays inside `settlement`.)
- **INV-9** — Every privileged admin/support action (refund, fee change, org suspension,
  impersonation, manual ticket issuance, PII export/delete) is written to the **append-only
  audit log**. Admin/support surfaces act on other contexts only via their providers (HR-2),
  never new tables (ADR-012).
- **HR-2** — No module reads/writes another module's tables. Use the module's public
  provider or a domain event.
- **HR-4** — Never call Stripe (or any network service) inside an open Postgres transaction.
  Commit DB work, then make the call, then record the result.
- **HR-5 / HR-6** — Order/payment finalization is driven by the **Stripe webhook** (never
  the client-side confirm return), and cross-context side effects (issue tickets, send
  email) are **enqueued transactionally** in the same tx as the state write.
- **HR-8** — The ticket-signing private key lives only in KMS (referenced by `secret_ref`),
  never in the DB or shipped to clients.
- **INV-3** — Every domain row is tenant-scoped; no un-scoped queries on tenant data.
- **INV-5** — Money is integer minor units (cents), computed server-side, never trusted
  from the client.
- **INV-6** — Authorization checks test **permissions** (e.g. `event:publish`), never role
  names. Adding an organizer tier must be data-only (a role + permission rows), no code change.

## Environment & toolchain gotchas

- **Node is installed via Homebrew and is NOT on the default PATH.** Every shell/command
  needs: `export PATH="/opt/homebrew/bin:$PATH"`. If `node: command not found`, this is why.
- **Monorepo via npm workspaces.** Run scripts from the repo root (`npm run test` fans out
  with `--workspaces --if-present`) or target one: `npm run <script> --workspace @increment/api`.
- **`apps/api` is CommonJS on purpose** (`tsconfig.base.json` → `module: commonjs`,
  decorators on). NestJS DI depends on emitted decorator metadata, which esbuild/tsx **drops** —
  so the app is compiled with `nest build` (tsc), NOT run under tsx. Do **not** switch
  `apps/api` to ESM or run the Nest app via tsx. (Tests are decorator-free and DO run via tsx.)
- **Secrets / env:** local config goes in `apps/api/.env` (gitignored; copy from
  `apps/api/.env.example`). Entrypoints load it via `dotenv`. `CLERK_SECRET_KEY` is set →
  the API uses the real `ClerkIdentityProvider`; unset → it falls back to
  `FakeIdentityProvider` (dev/tests). Production sets env in the platform secret store.

## Commands

Run from the repo root unless noted. (Prefix with the PATH export above.)

```bash
npm install                 # workspace install (root lockfile)
npm run typecheck           # tsc --noEmit across workspaces
npm test                    # all tests
npm run build               # nest build (apps/api → dist/)
npm run lint:imports        # dependency-cruiser — enforces HR-1/HR-7 boundaries

# in apps/api:
npm run start:dev           # nest start --watch (dev API)
npm run start               # node dist/main.js (after build)
npm run start:worker        # node dist/worker.js (pg-boss worker: sweeper etc.)
npm run db:generate         # generate a Drizzle migration after editing schema
npm run db:migrate          # apply migrations locally (drizzle-kit)
npm run migrate             # prod migration runner: node dist/db/migrate.js
npm run seed                # seed RBAC roles/permissions (node dist/db/seed.js)

# run a single test file:
node --import tsx --test src/modules/ordering/inventory.test.ts
# filter by test name:
node --import tsx --test --test-name-pattern "oversell" src/modules/ordering/inventory.test.ts
```

**Tests run against PGlite** (in-process Postgres/WASM) with the real migrations applied —
no DB server needed. A true-parallel concurrency test (proving INV-1 under load) belongs in
CI against a server Postgres (Phase 2); PGlite is single-connection.

## Architecture (big picture)

- **Modular monolith** (ADR-001), one Postgres, scaled horizontally — *not* microservices.
  Each **bounded context is a NestJS module** under `apps/api/src/modules/*`:
  `identity` (auth + tenancy + RBAC), `catalog` (events/ticket types), `ordering`
  (inventory + the checkout saga — the contention-critical core, never split out),
  `settlement` (Stripe/payments/payouts), `fulfillment` (signed-QR tickets + door scan),
  `notifications`, `discovery`, `marketing` (conversion funnel + consent (HR-9) —
  can't-backfill capture; consent via account/profile + post-purchase nudge, not checkout).
  The boundary rule (HR-2) is enforced by import-lint.
- **The checkout saga (`docs/architecture.md` §7) is the heart.** Reservation lifecycle:
  `AVAILABLE → HELD (10-min timer) → RESERVED (payment in flight) → SOLD`, with auto-release
  of expired/abandoned holds via the pg-boss sweeper. The current logic lives in
  `apps/api/src/modules/ordering/inventory.ts` (hold / order / `markOrderPaid` / sweeper) and
  is the reference for how transactions, idempotency, and held→sold finalization work.
- **Swappable seams (keep them clean — they're how this scales without rewrites):**
  - `SettlementProvider` — Stripe Connect now; Merchant-of-Record later (ADR-002). Every
    order writes an `organizer_earnings` row (INV-4) regardless of model.
  - `IdentityProvider` — Clerk now; the app's RBAC/tenancy stay in our DB (we do NOT use
    Clerk Organizations — HR-7).
  - `Queue` (`shared/queue/queue.ts`) — pg-boss now; BullMQ/Redis for high-throughput fan-out
    later (ADR-006).
  - Inventory strategy — Postgres row-locking now; Redis atomic-decrement for hot events
    later (ADR-003). Festival-scale onsales are reached by adding a waiting room + Redis
    inventory behind these seams, not by rewriting.
- **Data layer:** Drizzle (SQL-first — chosen for precise control over the inventory
  atomic-update/locking), schema in `apps/api/src/db/schema/*.ts` (one file per context),
  migrations in `apps/api/src/db/migrations/`. Conventions: UUID PKs, `timestamptz`,
  integer cents, Postgres enums for status sets, DB CHECK constraints to enforce invariants.

## Repo layout

```
apps/api/          NestJS modular monolith + Drizzle (the backend; built so far)
  src/modules/*    one folder per bounded context
  src/db/          schema, migrations, client, migrate, seed
  src/shared/      Money, errors, Queue interface
apps/web/          Next.js (buyer + organizer UI) — Phase 3, built; talks to the API via /api/* proxy
packages/contracts shared DTOs/types — planned
docs/              architecture.md (source of truth), deployment.md
```

## Roadmap & status

Build is sequenced into phases (riskiest correctness work — payments + inventory + webhooks
— proven early). Full roadmap in the plan file at
`~/.claude/plans/just-to-confirm-is-kind-koala.md`.

- **Phase 0 — Foundations** ✅ (monorepo, NestJS skeleton, `/healthz` + `/readyz`, worker,
  shared primitives, CI + import-lint, deploy config).
- **Phase 1 — Identity, tenancy & RBAC** ✅ (Clerk seam + Fake, GUEST→REGISTERED merge,
  permission RBAC guard, org signup, role seeding).
- **Phase 2 — Checkout saga end-to-end** ✅ (branch `phase-2-checkout-saga`, PR #1):
  ordering HTTP + idempotency interceptor, `settlement` module (`SettlementProvider` seam +
  `StripeConnectProvider`/Fake), transactional outbox + relay (HR-6), webhook signature verify
  + dedup (`processed_webhook_events`) + status-guarded finalize (F5/F6), `payments` row,
  `PAYMENT_FAILED` (F4), data-driven fee (event→org→7% default), Connect columns, and the
  RESERVED hold state + reservation sweeper + oversell-proof finalize. **Verified live on Render
  staging** (real signed Stripe webhooks: success + decline + RESERVED flip); the
  **true-parallel oversell test passes in CI** against server Postgres (gap 5). **Merged to
  `main`** via PR #1 (merge commit `617f638`).
- **Phase 3 — Catalog, discovery & buyer checkout UI** — ✅ `catalog` (authoring/publish),
  ✅ `discovery` (public event pages), ✅ checkout pricing (promo codes + sales tax, ADR-011),
  ✅ `apps/web` (organizer dashboard + guest checkout w/ Stripe PaymentElement), ✅ rate limiting
  on `/holds`+`/orders` (`shared/rate-limit.guard.ts` — in-memory per-instance; Redis-backed later
  per ADR-003). **Merged to `main`** via PR #2 (merge `191b45d`); rate-limit/cleanup follow-up on
  `phase-3-rate-limiting`. **Deferred to Phase 6:** organizer team management (invite staff —
  `organization_invitations` schema exists, flow unbuilt; pairs with admin-invite onboarding).
  **Exit criterion — ✅ DONE (2026-06-18):** staging e2e verified (Render API + Vercel web up;
  organizer signup → publish → guest purchase → confirmation + webhook 200).
- **Phase 4 — Fulfillment** — ✅ **COMPLETE & verified on staging** (merged to `main`, PR #4 `09b2bc7`). Signed-QR Ed25519
  tickets via a `TicketSigner` seam (**GCP Cloud KMS** `EC_SIGN_ED25519` / `LocalDevSigner` for
  dev-tests, HR-8), idempotent `issue-tickets` worker (F11), email delivery (`notifications` + a
  **Resend**/console `MailProvider` seam) with QR attachments, offline door scan (online check-and-set
  INV-8 + first-scan-wins reconcile + JWKS/revocation feeds), event-scoped **scan tokens** (2nd auth
  path) + `org.scanner` role, and an offline **scanner PWA** (`apps/web/scan`). Migration `0005`.
  **Merged to `main`** via PR #4 (`09b2bc7`). **Staging live-verify — ✅ COMPLETE (2026-06-18):**
  full chain confirmed end-to-end — paid order → ticket issued (GCP KMS signer live on
  `increment-worker`) → email with QR delivered → **door scan ADMITTED → re-scan DUPLICATE**. The
  earlier blocker was worker/Resend+KMS env on `increment-worker`, not code. A real **Resend sending
  domain** is now configured (off the `onboarding@resend.dev` test sender). The **Phase 3
  exit-criterion e2e** (organizer signup → publish → guest purchase) is also **done**. **Phase 4 is
  fully complete and verified.** Remaining for Phase 5: the "revoked ticket rejected" leg still has no
  HTTP trigger until refunds/cancellations wire `FulfillmentService.revokeTicket`.
- **Phase 5 — Money ops** — Connect KYC/onboarding (`charges_enabled` gating), payouts,
  reconciliation, refunds/cancellations + disputes, organizer reporting (incl. **sales-tax-collected
  report**, ADR-011). **Exit criterion — data-collection foundations (can't-backfill plumbing):**
  marketing-consent capture (HR-9), checkout demographics, and checkout funnel events — schema +
  write path live and accruing data, even though the demographics/funnel/CRM *dashboards* are later.
  **API foundation DONE** (branch `phase-5-data-collection`): `marketing.ts` activated (migration
  `0006`), new `marketing` module + `MarketingProvider` seam. Ordering captures the **funnel**
  best-effort (never blocks a sale); public `POST /funnel` ingest (top-of-funnel client steps only).
  **Consent + demographics are NOT collected at checkout** (UX decision 2026-06-17 — guest checkout
  stays clean): consent rides account signup/profile + a post-purchase nudge, person-demographics on
  the account profile (Phase 6). `POST /orders/:id/consent` serves the post-purchase nudge.
  **`apps/web` WIRED:** funnel beacons (EVENT_VIEWED/CHECKOUT_STARTED/ABANDONED + `sessionId` on
  holds/orders) + the post-purchase consent nudge on the confirmation page. See `docs/architecture.md`
  §12 (2026-06-17). **#2 is functionally complete.** Remaining bits ride the Phase 6 account surface
  (consent at signup + profile preference center; person-demographics on the profile).
  **Money-ops core — ✅ COMPLETE & live-verified on staging (merged to `main`, merge `b7221df`):**
  (1) Connect Express onboarding + `charges_enabled` publish gate; (2) organizer self-serve **refunds**
  (`settlement.issueRefund` reverses fee+transfer → order REFUNDED/PARTIALLY, audit-log INV-9, ticket
  revocation); (3) **event cancellation** (bulk buyer refunds via job); (4) organizer **reporting**
  (sales + **sales-tax-collected**, ADR-011) + the web orders/refund/cancel surface; (5) **disputes**
  (`charge.dispute.*`) + **payouts** (`payout.*`) webhook ingestion. **Staging live-verify done
  (2026-06-18, Stripe test mode):** onboarding→gate, a real cancellation refund, dispute + payout
  ingested. Ops fixes during verify: `render.yaml` preDeploy now runs the idempotent RBAC **seed**
  after migrations (new permissions were 403-stranded on first deploy), and the **worker** carries
  `STRIPE_SECRET_KEY`. **Deferred:** a guarded "reset Connect account" path (Phase 6 admin). See the
  [partner feature backlog](memory/partner-feature-backlog.md).
- **Phase 6 — Admin, support & trust tooling** — ✅ **BACKEND COMPLETE** (7 slices; slices 1–6 merged to
  `main`, slice 7 = DSAR + Connect-reset on `phase-6-dsar-connect`). All admin/support/trust surfaces +
  the registered-attendee experience are built and green.
  Platform-admin console (suspend/ban, fee overrides, fraud queue), **admin-initiated organizer
  onboarding** (invite + claim; owner still self-completes KYC), CS dashboard (lookup/refund/reissue/
  transfer), **append-only audit log** (INV-9, ADR-012), buyer self-service / my-tickets, GDPR/CCPA DSAR,
  and the **registered-attendee main-site experience** (separate surface from the organizer dashboard).
  - **Slice 1 — admin/RBAC foundation ✅ DONE (merged):** new PLATFORM-scoped
    permissions (`org:view_all`/`org:suspend`/`org:fee_override`/`audit:view`, data-only INV-6,
    auto-granted to `platform.admin`); **org suspension** (migration `0008`) gating publish + new
    orders; **admin fee override**; the **`modules/admin`** surface (owns no tables, acts via identity
    providers per ADR-012, every privileged write audit-logged INV-9) — `GET /admin/orgs[/ :orgId]`,
    `POST .../suspend|unsuspend`, `PATCH .../fee`, `GET /admin/audit`. typecheck + 105 tests +
    import-lint green. See `docs/architecture.md` §12 (2026-06-18).
  - **Slice 2 — invitation & claim flows ✅ DONE (merged):** organizer team
    management + admin-initiated onboarding on the existing `organization_invitations` schema (no
    migration). New roles `org.manager`/`org.staff` + `org:create` permission (data-only). Token-based,
    email-bound claim that reuses §4.2/INV-7 GUEST→REGISTERED; `InvitationsService`/`InvitationsController`
    (`/orgs/:orgId/invitations` + `POST /invitations/accept`), `POST /admin/orgs` (ownerless org + owner
    invite, no KYC bypass), `send-invitation` email job (HR-6), all audit-logged (INV-9). typecheck +
    build + 110 tests (new `invitations.test.ts`) + import-lint green.
  - **Slice 3 — customer-support surface + impersonation ✅ DONE (merged):** the CS
    dashboard backend + the authz enabler for platform-scoped non-admin roles. `Principal.platformPermissions`
    + `can()` platform-scoped check (org endpoints still need org membership); new `support.agent` role +
    `support:lookup/refund/reissue/impersonate` perms (data-only). `modules/support` (owns no tables):
    order/buyer lookup + "view as", refund (same settlement path), resend, and **time-boxed audit-logged
    impersonation** (`imp_` HMAC Bearer → target's principal via AuthGuard, `IMPERSONATION_SECRET`).
    All audit-logged (INV-9). typecheck + build + 119 tests + import-lint green.
  - **Slice 4 — registered-attendee surface ✅ DONE (merged, `phase-6-attendee-web`):** one identity,
    two surfaces with a context switch (§4.1/§4.2). Backend `GET /me/orders`. Web: context-aware
    `SiteNav` (Browsing ⇄ Organizing), attendee **`/account`** (orders, session-protected), and the
    **`/invite`** claim page (uses slice-2 invitations).
  - **Slice 5 — attendee surface completion ✅ DONE (not yet merged, branch `phase-6-attendee-finish`):**
    `GET /me/tickets` (issued tickets + server-rendered QR data URL, no web QR dep) and `GET/PATCH
    /me/profile` (profile + account-level marketing consent). Web: account sub-nav + `/account/tickets`
    (QR) + `/account/profile` preference center. API 126 tests + lint green; web `tsc` + `next build` green.
  - **Slice 6 — admin console + team-management web UIs ✅ DONE (not yet merged, branch `phase-6-admin-web`):**
    `/admin` platform-admin console (org lookup/suspend/fee/audit-log, client-gated on isPlatformAdmin)
    + organizer `TeamPanel` on `/dashboard/:orgId` (invite/list/revoke). Web-only; `useApi` gained
    `DELETE`. web tsc + next build green.
  - **Slice 7 — DSAR + guarded Connect reset ✅ DONE (not yet merged, branch `phase-6-dsar-connect`):**
    `POST /admin/orgs/:id/connect/reset` (`connect:reset`, balance-guarded via new
    `SettlementProvider.getAccountBalanceCents`; clears the binding so the org re-onboards) +
    GDPR/CCPA `GET /support/users/:id/export` (`pii:export`) / `POST /support/users/:id/erase`
    (`pii:erase`, platform.admin only — `anonymizeUser` + ticket attendee scrub, financial rows kept).
    All audit-logged (INV-9). API 130 tests + build + lint green.
  - **Phase 6 is functionally complete.** Optional later polish: web forms for DSAR/Connect-reset (the
    APIs exist; admin can call them). (`IMPERSONATION_SECRET` must be set in the platform secret store
    before CS impersonation is used in prod.) **Next: Phase 7 — hardening & launch gates.**
- **Phase 6 — Admin, support & trust tooling** — ✅ COMPLETE + merged + pushed.
- **Phase 8 — Production UI / "Studio" design refresh** (branch `design-refresh`, mostly merged to
  `main` + deployed) — the frontend overhaul. **Two themes:** buyer = light `.theme-buyer`, organizer =
  dark `.theme-studio`. DONE: design-system foundation; light buyer surface (Discover/event/checkout/
  account); dark organizer **Studio dashboard v1** (Overview/Events-tabs/Event-detail+ledger+lineup/
  Orders/Reporting/Payouts/Team/Settings); **Tier-1 "Pulse" reporting** (Recharts); ALL surfaces on the
  design system — the whole `(legacy)` route group is **deleted** (scanner→`(scan)`, admin→`(admin)`,
  invite→`(studio)`); demographics-at-signup; **venue Google-Places autocomplete**; **Spotify artist
  lineup** (embed + full API via an env-gated `ArtistProvider` seam). Remaining: buyer nav dead links,
  WCAG 2.1 AA pass, ticket transfer, reporting Tier 2/3 (funnel/audience). Resume anchor:
  `docs/design/studio/README.md` + memory `production-ui-phase` / `open-work-tracker`.
- **Phase 9 — Enterprise hardening + SOC 2** (Flexworks-driven; absorbs old Phase 7) — full plan in
  `docs/phase-9-enterprise-hardening.md` + memory `phase-9-enterprise-hardening`. Slices 9.0–9.7
  (prod-hardening quick-wins, observability/IR, reliability/DR, security review, SOC 2, enterprise SSO,
  + **9.6 money-safety/delivery** [reconciliation + webhook safety-net, ticket-delivery reliability,
  MFA, Redis rate-limit, kill switch] and **9.7 legal baseline**). **Refined 2026-06-21:** no
  procurement deadline → robustness leads, SOC 2 *attestation* deferred; order **9.0 → 9.6 →
  9.1→9.2→9.3 → 9.7**. **IN PROGRESS:**
  - **9.0a — HTTP hardening ✅ DONE (merged, PR #6 `db4c971`):** helmet, CORS allowlist, trust-proxy +
    body-limit (webhook raw-body preserved, HR-5), global ValidationPipe + `AllExceptionsFilter` (no
    stack/PII leak). First e2e harness (@nestjs/testing+supertest); 10 new tests; `/code-review` clean.
  - **9.0b — Sentry ✅ DONE (merged, PR #8 `b0b85a7`):** error tracking + sampled tracing + cron
    check-ins across API/worker/web behind the `SENTRY_DSN`/`NEXT_PUBLIC_SENTRY_DSN` seam; only
    unexpected 500s sent; worker money-job failures captured; `release`=git SHA; `sendDefaultPii:false`.
    DSN set on Render+Vercel. Deferred: `SENTRY_AUTH_TOKEN` (source maps), beforeSend scrubber, per-env DSNs.
  - **9.0c — supply-chain scanning ✅ DONE (merged, PR #10 `2850573`):** audit-ci (high/critical gate +
    allowlist), Dependabot, gitleaks (CLI). Fixed multer DoS (override); Drizzle SQLi allowlisted +
    tracked. CodeQL/SAST deferred (private repo needs GHAS — use Semgrep CLI later).
  - **9.0d — audit-log IP + user-agent ✅ DONE (merged, PR #23 `cd423b0`):** ALS request context →
    recordAudit captures de-spoofed ip + UA (INV-9); `user_agent` column (migration 0016); clientIp
    helpers de-spoofed. Decision pending: audit-log PII vs DSAR erase (GDPR Art. 17(3) — see tracker).
  - **Remaining 9.0:** edge WAF + locked origin (**deferred — needs Cloudflare acct + final domain**),
    rollback runbook. **9.0 otherwise done.**
  - **9.6 — money-safety & delivery (IN PROGRESS):**
    - **Reconciliation safety-net ✅ DONE (merged, PR #25 `405eab8`):** scheduled job recovers orders
      whose succeeded webhook was lost; `SettlementProvider.retrievePaymentIntent`; idempotent +
      oversell-proof + amount-checked; Sentry alerts on recovered/diverged/mismatched.
    - **Ticket-delivery reliability ✅ DONE (merged, PR #27 `fc95500`):** `MailProvider.verifyWebhook`
      seam + `POST /webhooks/resend` (Svix-signed) → `email_suppressions` (migration 0017) on hard
      bounce/complaint; pre-send suppression check; Sentry alerts. Needs `RESEND_WEBHOOK_SECRET` +
      Resend webhook → `/api/webhooks/resend` to activate. Fallback mailer deferred.
    - **Tenant-isolation test suite ✅ DONE (merged, PR #30 `dcdeda2`):** data-layer INV-3 tests
      (`apps/api/src/tenant-isolation.test.ts`) — org-scoped catalog/reporting/refund paths refuse
      another org's data; complements the authz-chokepoint tests in identity.test.ts.
    - **Kill switch / maintenance mode ✅ DONE (merged, PR #32 `4d5ff14`):** global `platform_flags`
      (migration 0018) + `shared/platform-flags.ts`; `platform:maintenance` perm; `GET/POST
      /admin/maintenance` (audit-logged); createHold/createOrder → 503 when on (webhook finalization
      NOT gated). Toggle via the admin API; no web UI yet.
    - **Dead-letter + retry ✅ DONE (merged, PR #34 `30046d8`):** durable money/delivery jobs retry 5×
      then dead-letter to `dead_letter_jobs` (migration 0019) + Sentry alert (`shared/queue/dead-letter.ts`);
      send-invitation retryLimit 0 (not idempotent).
    - **Redis-backed rate limiting ✅ DONE (merged, PR #36 `9e45f2b`):** store seam
      (`shared/rate-limit.store.ts`) — in-memory dev/tests, Redis (global across replicas) when
      REDIS_URL set; atomic Lua, fails-OPEN, `req.ip` de-spoofed; bucket-per-route.
    - **MFA enforcement ✅ DONE (merged, PR #38 `7705f1a`):** Clerk `twoFactorEnabled` →
      `Principal.mfaEnabled`; PermissionsGuard demands 2FA for sensitive perms (safe-by-default
      `mfa.ts`); env-gated `MFA_ENFORCEMENT=on` (default off — enrol in Clerk first); platform admins
      not exempt; 403 `mfa_required`.
    - **Dead-letter replay endpoint ✅ DONE (merged, PR #40 `1666fd4`):** platform-admin `GET
      /admin/dead-letter` + `POST /admin/dead-letter/:id/replay` re-enqueue an exhausted job via the
      transactional outbox (HR-6), stamp `resolved_at`, audit `dlq.replay` (INV-9, with payload
      `organizationId`); data-only perms `dlq:view`/`dlq:replay`, both MFA-gated. No schema change.
    - **FallbackMailProvider ✅ DONE (merged, PR #41 `92d3cdc`):** wraps primary+secondary `MailProvider`
      (send → fallback on failure → rethrow-if-both-fail, Sentry-alerted); `verifyWebhook` stays on
      primary. Wired in `create-mail-provider` but inert until a concrete secondary is added —
      `createSecondaryMailProvider()` is the extension point (**TODO:** SMTP/nodemailer provider).
    - **9.6 COMPLETE.** One open TODO carried forward: the SMTP fallback mail provider.
  - **9.1 — observability & IR (IN PROGRESS):**
    - **Correlation IDs + structured JSON logging ✅ DONE (merged, PR #43 `2e219da`):** per-request ALS
      `requestId` (honor sane inbound `x-request-id` else UUID; echoed on the response header;
      correlation-only, not authz/audit); `shared/logger.ts` subclasses Nest 11's `json` ConsoleLogger
      to stamp it (JSON in prod/`LOG_FORMAT=json`, pretty in dev); wired in main.ts (app.useLogger +
      bufferLogs) + worker.ts (Logger.overrideLogger); `requestId` in the error envelope + Sentry tag.
      Live-verified. **Set `LOG_FORMAT=json` on Render** (API + worker) to get JSON logs in prod.
    - **Correlation id propagated HTTP→jobs ✅ DONE (merged, PR #45 `f3aa62d`):** outbox
      `correlation_id` (migration 0020) stamped by `enqueueInTx`; relay carries it into the pg-boss
      payload under a reserved key (`shared/queue/job-context.ts`); worker runs each job in that
      correlation scope (`runWithJobCorrelation`) so its logs + anything it enqueues inherit the id
      (fresh per-run id for scheduled jobs/replays); key stripped at the dead-letter boundary. Worker
      handlers refactored to a single `job<T>` wrapper.
    - **Remaining 9.1:** pick + wire a **log platform** (retention/search — Grafana/Better Stack/Axiom)
      + **alerting/on-call**; **OTel tracing** on checkout/webhooks; **IR runbook** + severity/postmortem
      template; uptime/synthetic monitoring; **public status page**. Then 9.2 DR → 9.3 security → 9.7
      legal; 9.0 edge WAF still deferred (Cloudflare/domain).

Work **one phase at a time**, each on its own branch (`phase-N-*`, stacked on the prior).
**Phases 0–5 are merged on `main` and live-verified on staging.** Phase 2 (PR #1) and Phase 3 (PR #2)
landed via PRs; Phase 4 via PR #4; **Phase 5 (data-collection + money-ops core) via direct merges**
(`4e9893d`, `b7221df`) plus the post-verify wrap-up (`0cc5112`). **Phase 6 — Admin, support & trust
tooling is next** (branch off `main`). Phase 6 also absorbs items deferred from earlier phases:
organizer **team management** (invite staff — Phase 3), consent-at-signup + profile preference center
+ person-demographics on the profile (Phase 5 data-collection), and a guarded **"reset Connect
account"** path (Phase 5 money-ops). The user also wants Phase 6 to deliver a **registered-attendee
experience on the main site, cleanly separated from the organizer dashboard** (one Clerk identity,
two non-overlapping surfaces with a context switch — not mutually-exclusive accounts). See the
project memory (`memory/`) — especially [Phase 6 kickoff](memory/phase-6-admin-trust.md) — so a new
session resumes without losing context.

## How to work here

### Development process & version control (FOLLOW EVERY SESSION — uniform across all sessions)

**Production app handling real money. `main` is always releasable and is NEVER committed to
directly.** Every change lands via a branch + PR. The full process is
**`docs/development-process.md`** (read it once); the essentials, which every session follows
identically:

- **Start every coding session from latest `main`, and check what's in flight first** (so
  parallel sessions don't collide):
  ```bash
  git fetch --all --prune && git switch main && git pull
  git branch -a       # + read the "Roadmap & status" above + memory open-work-tracker + `gh pr list`
  git switch -c <type>/<scope>-<slug>   # branch off fresh main, e.g. feat/phase-9.0-app-hardening
  ```
  Types: `feat fix refactor perf test docs chore ci build`. One logical change per branch; keep it
  small and short-lived. One branch per task; **never two sessions on the same branch.**
- **Commit — Conventional Commits:** `<type>(<scope>): <imperative summary>` (≤72 chars) + a body
  saying *why* (reference the invariant/ADR/HR it touches) + the trailer
  `Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>`.
- **Verify before every commit (all green):** `npm run typecheck` && `npm test` &&
  `npm run lint:imports` && `npm run build`. Risky change → boot the app (`node dist/main.js` →
  curl `/healthz`). **Schema change** → `npm run db:generate`, commit the migration, expand/contract
  (backward-compatible so rollout/rollback never breaks the app).
- **PR & merge:** push the branch, `gh pr create --base main` with a body (what / why / risk /
  test evidence); CI must be green; **squash-merge** for linear history; delete the branch. Tag
  releases on `main` with SemVer (`vX.Y.Z`); promote the *same* artifact staging→prod.
- **Land-the-work checklist (so the next session inherits accurate state):** append a dated entry
  to `docs/architecture.md` §12, update the "Roadmap & status" above, and update memory
  (`open-work-tracker` + the relevant phase file). Push branches to `origin` so other sessions
  see them.
- **Autonomous delivery (durable authorization, 2026-06-21):** Claude **owns the full cycle —
  branch, commit, push, open PR, and squash-merge to `main` — without waiting for the user to
  review or approve.** The user trusts Claude to manage the code as long as the process is
  followed. Because no human reviews, the automated gates are the safety net and are
  non-negotiable: **CI must be green before merge**, the verification gates above must pass, and
  for any change touching the **money / inventory / webhook / PII / auth paths** run a
  `/code-review` self-review pass and address findings before merging. Never force-push or rewrite
  `main`'s history, never merge red CI, never commit secrets. **Reinstate human PR approval once
  real production money is flowing** (Stripe live mode) — the user will say when; until then,
  proceed autonomously.

### Other

- **External accounts gate some verification, not development.** Clerk secret key is set
  (auth works live). Still pending the user: **Stripe** test keys (Phase 2), cloud accounts
  (Render/Vercel/managed Postgres — Phase 0 deploy), **GCP Cloud KMS** key for ticket signing
  (`GCP_KMS_KEY_NAME` + service-account creds, algorithm `EC_SIGN_ED25519`) and a **Resend** API
  key + verified sending domain (`RESEND_API_KEY`, `MAIL_FROM`) for email (Phase 4).
  Until provided, build behind the interfaces and verify with the Fake/PGlite paths
  (`LocalDevSigner`, console mailer).

## Don'ts (project-specific)

- Don't introduce microservices, multi-region inventory writes, or a Clerk/Stripe call
  outside its module.
- Don't build Merchant-of-Record machinery (ledger, payouts engine, custom KYC) yet (HR-3) —
  only the `SettlementProvider` interface + the Connect adapter + the earnings record.
- Don't add features without the auth + RBAC + tenant guard on the endpoint.
- Don't invent answers for items marked `OPEN`/deferred in `docs/architecture.md` §11.
