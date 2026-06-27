# Event Ticketing Platform — Architecture (Source of Truth)

> **Purpose of this document.** This is the canonical architecture reference for the
> platform. It is written to be consumed by both humans and coding LLMs. When
> implementing, **treat the Invariants and Hard Rules (§10) as non-negotiable
> constraints.** If a task seems to require violating one, stop and flag it rather
> than working around it.
>
> **Status:** Living document. Last updated 2026-06-10.
> Sections marked `OPEN` are not yet decided — do not invent answers for them.

---

## 1. Vision & Scope

A self-serve, multi-tenant event ticketing platform (think Eventbrite, growing toward
Tixr/Ticketmaster capabilities). Organizers sign up, create events, and sell tickets;
buyers across the country discover events and purchase tickets.

### Confirmed product constraints

| Dimension | Decision | Implication |
|---|---|---|
| Inventory model | **Tiered general admission** (GA, VIP, and other categories). **No reserved seating.** | Inventory is a per-ticket-type integer counter, not a seat map. |
| Demand profile | **Steady long-tail now**, must be **onsale/high-demand ready later**. | Build correct concurrency now; defer virtual-queue machinery, but pre-draw the seam. |
| Supply side | **Self-serve organizers** (multi-tenant marketplace). | Onboarding, KYC, marketplace payments, payouts, per-organizer branding, abuse surface. |
| Resale / secondary market | Not in v1. | Keep ticket ownership/transfer model clean so it can be added later. |

---

## 2. Technology Stack

| Layer | Choice | Notes |
|---|---|---|
| Backend | **TypeScript + NestJS** | Framework modules map 1:1 to bounded contexts (§4). DI + module encapsulation enforce boundaries. |
| Frontend | **Next.js (React)** | SSR/SEO for public event pages (discovery), rich organizer dashboards, CDN-friendly. |
| Primary DB | **PostgreSQL** | Single primary writer; read replicas added for scale. Source of truth for inventory & orders. |
| ORM / query layer | **Drizzle** | SQL-first + type-safe; full control over atomic conditional UPDATE and `SELECT ... FOR UPDATE` (ADR-005). |
| Async / queue | **pg-boss** (Postgres-backed) | Transactional enqueue in the same tx as domain writes (ADR-006). Behind a thin interface so a Redis queue can be added later. |
| Cache / future hot-path | **Redis** | Caching now; atomic-decrement inventory strategy for hot events later (ADR-003). |
| Payments | **Stripe (Connect, Express)** | Only accessed inside the `settlement` module (HR-1). MoR-ready (ADR-002). |
| Money units | **Integer minor units (cents)** | Never floats. Currency tracked per event. |

Exact infra (hosting topology) is `OPEN` (§11).

---

## 3. Architectural Decisions (ADRs)

### ADR-001: Modular monolith, not microservices

**Decision.** One deployable application, one primary Postgres. Enforce **strict module
boundaries in code** (the bounded contexts in §4). Communicate between modules via
in-process domain events and explicit interfaces — never by reaching into another
module's tables.

**Rationale.**
- Scale of data/tenants/traffic is a *different axis* from service decomposition.
  Microservices solve an **organizational** problem (many teams deploying
  independently) at the cost of distributed-systems complexity. One team + a
  correctness-critical core → that tax is not worth paying in v1.
- "Many customers, many events, nationwide, high traffic" is a **scaling** problem,
  solved identically with or without splitting: stateless app tier, read replicas,
  caching, CDN.
- Ticketing's hard problem is **concentration** (one hot event hammering one inventory
  row). Microservices do *nothing* for that — the hot row is still hot. Solved via
  ADR-003, not decomposition.

**Consequences / extraction seams.** Keep Inventory & Orders in the monolith; scale it,
never split it. Pre-drawn first-to-extract-later candidates (do NOT extract in v1):
Discovery/Search, Notifications, Door scan/validation.

**Geo constraint.** Inventory writes are **single-region / single-writer** (INV-2).
Replicate reads globally (CDN/replicas); keep writes in one region.

### ADR-002: Marketplace payments — start on Stripe Connect, stay MoR-ready

**Decision.** Payments behind a `SettlementProvider` interface (§8). Ship v1 with
**Stripe Connect (Express)** only. Design so a future **Merchant-of-Record (MoR)**
implementation can slot in behind the same interface, potentially routed per-organizer.

**Rationale (margin trade).** On a $50 ticket with a $4.00 platform fee:

| | Stripe Connect | You as MoR |
|---|---|---|
| Card processing | ~2.9% + $0.30 ≈ $1.87 | negotiated ~2.3–2.5% + $0.10 ≈ $1.40 |
| Gross margin / ticket | ≈ $2.05 | ≈ $2.55 **+ float** |
| Compliance owned by | mostly Stripe | **you** (KYC, 1099-K, sales tax, chargebacks, possible money-transmitter licensing) |

MoR adds ~$0.40–0.60/ticket + treasury float, but only pays for its ops overhead at
serious GMV. Connect ships fast and offloads compliance.

**Consequences.** Build the interface + `settlement` module now; implement ONLY
`StripeConnectProvider`. Do **not** build MoR machinery yet (HR-3). **Record an
`organizer_earnings` row on every order** regardless of model (INV-4) — cheap insurance
so a future ledger has its truth source with no back-fill.

### ADR-003: Inventory concurrency — Postgres row-locking now, Redis escape hatch later

**Decision.** v1 enforces inventory correctness with **Postgres transactional atomic
conditional updates** (see §7) in the same transaction as the hold/order write. Keep the
inventory module behind a narrow interface so a **Redis atomic-decrement** strategy drops
in for hot events later without touching callers.

**Future high-demand path (additive, no v1 rework):** (1) virtual queue gates entry into
`HELD`; (2) Redis atomic decrement for the hot event; (3) horizontal app tier + read
replicas everywhere else.

### ADR-004: End-to-end TypeScript (NestJS + Next.js)

**Decision.** TypeScript across backend and frontend. NestJS modules are the physical
embodiment of the bounded contexts; Next.js serves public pages and dashboards.

**Rationale.** One language reduces context-switching and shared-type duplication
(DTOs/contracts shared between API and UI). NestJS's module system + dependency injection
let us *enforce* the boundary rules (HR-2) structurally, not just by convention. Strong
static types are a meaningful guardrail for AI-assisted codegen.

### ADR-005: Drizzle as the ORM / query layer

**Decision.** Use **Drizzle** for schema, migrations, and queries against Postgres.

**Rationale.** Our inventory correctness (INV-1) is built on hand-written atomic SQL —
the conditional `UPDATE ... WHERE (total - sold - held) >= :qty` and `SELECT ... FOR
UPDATE` row locks (§7). A SQL-first, type-safe layer gives us precise control over exactly
these queries instead of fighting an abstraction where it matters most, while still
providing typed results and managed migrations for the large CRUD surface. It is lighter
than TypeORM and avoids the raw-escape-hatch split that a higher-level ORM would force on
the hot path.

**Consequences.** Schema lives in Drizzle table definitions; migrations are generated and
version-controlled. The contended inventory queries are written as explicit SQL via
Drizzle, transactional with the surrounding hold/order writes.

### ADR-006: pg-boss (Postgres-backed) as the queue

**Decision.** Use **pg-boss** for async work (sweeper, fulfillment/ticket issuance,
notifications). Access it behind a thin internal queue interface.

**Rationale.** pg-boss runs on the Postgres we already operate — no new infra — and gives
us the property that matters most for correctness: **transactional enqueue**. We can
enqueue "issue tickets" and "send confirmation" jobs in the *same transaction* that marks
an order `PAID`, so a crash can never leave a paid order without its follow-up work, and
no job ever fires before its triggering write commits. This is the natural fit for the
webhook-driven finalization (HR-5) and the event-driven, idempotent fulfillment (F11).
Mirrors our "start simple, add Redis only when load demands" philosophy (ADR-003).

**Consequences.** Domain side effects that cross contexts after a state transition are
**enqueued transactionally**, not fired inline (HR-6). A Redis-backed queue (e.g. BullMQ)
for high-throughput fan-out can be introduced later behind the same interface.

### ADR-007: Permission-based RBAC, roles scoped to organization

**Decision.** Authorization is **permission-based RBAC**. Code checks granular
*permissions* (capabilities), never hardcoded role names. A **role** is a named bundle of
permissions and is *data*, not code. Organizer roles are scoped to an organization
(tenant); platform admin and buyer are global scopes.

**Rationale.** The platform needs `admin`, `buyer`, and `organizer` now, and anticipates
additional organizer tiers (e.g. Owner / Manager / Staff / Door-Scanner) with different
permissions later. Checking permissions rather than role names means adding a tier is an
**insert** (new role + permission mappings), with zero code changes — vs. hunting down
scattered `if (role === 'ORGANIZER')` checks. (See §4.1 for the model.)

**Consequences.** A permission catalog (typed constants) lives in code; the role→permission
mapping is data (seeded, expandable). v1 seeds only the roles it needs; new tiers are added
as data. This ADR covers authorization; authentication is ADR-008.

### ADR-008: Managed authentication via Clerk, behind a swappable IdentityProvider seam

**Decision.** Use **Clerk** as the managed authentication provider for all human logins
(registered buyers, organizer members, platform admins). Clerk handles credentials, MFA,
social, passwordless (magic-link/OTP), and login bot defense. **Authorization stays in our
RBAC (§4.1)** — Clerk only authenticates; we resolve permissions ourselves. Clerk is
accessed **only inside the `identity` module**, behind an internal `IdentityProvider`
interface, so it is swappable (same pattern as Stripe in `settlement`).

**Sessions.** The web app uses Clerk-issued, server-validated sessions delivered as
**httpOnly, Secure, SameSite cookies** — revocable on demand. Native clients (the future
door-scanner) and any public API use **API access tokens / OAuth**, not cookies. (We chose
cookies over JWT-in-localStorage primarily for instant revocation on a money-handling app.)

**Identity mapping.** Our `user` row carries `external_auth_id` referencing the Clerk
identity (nullable for guests — §4.2). On first authenticated login we find-or-create the
`user` and resolve memberships/roles ourselves.

**Do NOT use Clerk Organizations.** Our `organization` / `organization_membership` tables
are the source of truth for tenancy and RBAC. Clerk's org feature is unused, to avoid
forking the domain and creating lock-in.

**Consequences.** MFA required for organizer members and platform admins; optional for
buyers. Clerk SDK isolation is enforced by HR-7.

**Plan & cost (Clerk Pro).** Run on the **Pro** tier (~$25/mo base, 50k MAU included,
+$0.02/MAU) — the minimum that supports MFA (required above) and removes Clerk branding.
Two cost levers fall out of our design: (1) guest-checkout buyers are **not** Clerk users
(§4.2), so MAU tracks only registered buyers + organizer staff; (2) tenancy/RBAC live in
our DB (HR-7), so we **skip Clerk's ~$100/mo B2B Organizations add-on**. Prefer TOTP/passkeys
over SMS MFA to avoid per-message telecom cost. Enterprise SSO/SAML for large organizers is
a later, purchasable add-on (volume pricing) — not needed for v1; no re-architecting when
added.

### ADR-009: Offline-capable signed-token ticket validation

**Decision.** Each issued ticket's QR encodes an **asymmetrically-signed token (Ed25519)**.
The `fulfillment` service holds the private signing key; the door-scanner app holds only
the **public key** and verifies authenticity **fully offline** (valid signature, event
matches, not expired) — no network call needed to prove a ticket is genuine. Double-scan
prevention uses server-side redemption state when online; offline scanners cache
redemptions locally and reconcile on reconnect (**first-scan-wins**).

**Signed token payload.** `{ kid, ticket_id, event_id, ticket_type_id, issued_at }`. The
`kid` (key id) lets scanners hold multiple public keys, enabling key rotation.

**Redemption / double-scan.** Columns `ticket.redeemed_at`, `redeemed_by_device`,
`redeemed_gate`. Online scan = atomic check-and-set:
`UPDATE ticket SET redeemed_at = now(), ... WHERE id = :id AND redeemed_at IS NULL`
(0 rows ⇒ already redeemed ⇒ reject). Offline scan = record locally, admit, sync on
reconnect; the server keeps the first scan and flags later duplicates for staff review
(INV-8).

**Revocation (refunds / cancellations).** Revoked tickets are added to a revocation list
synced to scanners. **Documented tradeoff:** offline *authenticity* is always available,
but a scanner only knows about revocations it has *synced* — a revoked-but-unsynced ticket
could pass at a fully-offline gate. Mitigate with frequent/periodic sync near doors.

**Key security.** The signing private key lives only in `fulfillment` (HR-8); scanners
receive public keys only. Keys are per-environment and rotatable via `kid`. **Custody (Phase 4
decision):** the private key lives in **GCP Cloud KMS** (algorithm **`EC_SIGN_ED25519`**,
PureEdDSA — verified to natively support Ed25519); the app calls KMS to sign and only ever
holds the public key. The `TicketSigner` seam (`KmsTicketSigner` vs in-process `LocalDevSigner`)
keeps this swappable — AWS KMS also added native Ed25519 (Nov 2025) and would drop in behind the
same interface. `signing_keys.secret_ref` stores the KMS key resource name; `tickets.token`
stores the already-signed public JWS (never the key).

**Future.** Rotating/dynamic QR (SafeTix-style) is the anti-screenshot/anti-resale upgrade,
naturally added with a buyer mobile app and the secondary-market feature.

### ADR-010: Hosting — managed split, single region

**Decision.** **Vercel** hosts the Next.js web app (CDN + edge SSR). The **NestJS API and
pg-boss workers** run on a managed container platform (**Fly.io or Render**). **Postgres is
managed** (**Neon or RDS**) — single primary writer (INV-2) with read replicas added for
scale. **Redis is managed.** Single region (US) for v1.

**Rationale.** Fast to ship, minimal ops, and each tier scales independently per §9. Honors
the single-region/single-writer inventory constraint while serving global reads via Vercel's
CDN and Postgres read replicas. Swappable later (e.g. to AWS) without app changes.

### ADR-011: Sales tax — calculate & collect via Stripe Tax; organizer remits (Connect seller-of-record)

**Decision.** The platform **calculates** US sales/use tax on taxable ticket sales at checkout
using **Stripe Tax** (invoked only inside `settlement` — HR-1), **displays** it as a separate,
server-computed line (INV-5), and **collects** it as part of the destination charge. Under Stripe
Connect the connected **organizer is the seller / merchant of record**, so the collected tax
settles to the organizer, who is responsible for filing and remittance. The platform provides each
organizer a **tax-collected report** (per event / period). The platform does **not** remit tax on
organizers' behalf, run a tax ledger, or take on MoR / money-transmitter machinery in v1.

**Rationale.** Taxability of admissions varies by state and jurisdiction; a calculation provider
(Stripe Tax) avoids hand-maintaining rate tables, while keeping **remittance with the
seller-of-record** matches the Connect liability model (ADR-002) and avoids the compliance burden
that only pays off at MoR scale. Calculation + collection + reporting is the right v1 line; full
remittance automation is an MoR-era capability.

**Consequences.** Stripe Tax enabled on PaymentIntents in `StripeConnectProvider`; tax stored per
order (`tax_cents`) and surfaced in `organizer_earnings` / reporting; Phase 5 reconciliation covers
tax collected vs Stripe. Taxable-vs-exempt is a **catalog** attribute on the event / ticket type.
Organizer onboarding captures tax registration where required. **One genuinely legal call — the
seller-of-record / remittance split — must be confirmed with counsel before launch.**

### ADR-012: Admin & support surfaces operate via module providers; append-only audit log

**Decision.** Platform-admin and customer-support capabilities are **not a new bounded context
that owns data** — they are surfaces that act on the existing contexts strictly through those
modules' **public providers / domain events** (HR-2): a support refund calls `settlement.refund`,
never writes settlement tables; a suspension goes through an `identity` provider. Every privileged
action is recorded in an **append-only audit log** (a shared cross-cutting concern): actor, action,
target, tenant, timestamp, and before/after where relevant. **Support impersonation** of a buyer or
organizer is explicit, time-boxed, permission-gated, and audit-logged.

**Rationale.** Keeps module boundaries intact while adding operational reach. The audit log is a
money + PII compliance requirement (disputes/chargebacks, GDPR/CCPA, internal-abuse defense) and
feeds the Phase 7 security review. Building admin/support on the same providers features use means
no privileged back-door around the invariants.

**Consequences.** New permission keys (e.g. `org:create`, `org:invite`, `org:suspend`,
`refund:issue`, `support:impersonate`, `pii:read`) join the catalog (INV-6); admin/support UI lives
in `apps/web` behind `platform.admin` / support roles. **Buyer self-service** (order lookup,
my-tickets, transfer, refund request) rides the `identity` GUEST→REGISTERED model (§4.2, INV-7).
GDPR/CCPA data-subject export/delete and data-retention enforcement are `identity`/support
capabilities. See INV-9.

**Admin-initiated organizer onboarding.** Alongside self-serve org signup (`POST /orgs`), an admin
may **create an org and email-invite its owner** to claim it, via a token-based
`organization_invitation` (owned by `identity`). Claiming binds the invitee's Clerk identity to an
`org.owner` membership — the same convergent model as buyer claim/merge (§4.2). The invited owner
still completes their **own** Stripe Connect KYC; admins do **not** bypass `charges_enabled` (no
money moves until Stripe clears the account). This keeps the marketplace self-serve by default while
allowing white-glove onboarding of larger organizers.

### ADR-013: Organizer hierarchy — Company → Organization → Event (accepted, **deferred**)

**Status.** Accepted but **not built in v1.** Recorded now so the data model stays *additive* and we
don't bake in flat-world assumptions. Current customers run a single organization; we ship flat
(**Organization → Event**) and add the company layer only when a multi-venue operator needs it.

**Decision.** Support a future **two-level tenancy hierarchy**: a **Company** (parent account, e.g.
"TAO Group") owns multiple **Organizations** ("groups", e.g. Omnia, Hakkasan), each of which owns its
own events/orders/inventory/payouts/staff. The **Organization stays the data-tenant** (INV-3
unchanged); the **Company is a thin access + rollup layer above it — never a second write-scope.** A
**company-level membership fans out** to grant access across all child orgs (the "admin who sees it
all"), while employees keep **org-scoped** memberships (an Omnia staffer sees only Omnia).

**Shape when built (kept additive — an expand migration, not a refactor).**
- New `companies` table + a **nullable** `organizations.company_id` (existing orgs = `null`).
- **RBAC extends data-only (INV-6):** add a `COMPANY` role scope + a company-admin role; principal
  resolution expands a company membership into the union of its child orgs' permissions. **No change
  to per-org authorization** — org endpoints keep checking the same org-scoped permissions.
- **Data stays org-scoped:** events, orders, inventory, Stripe Connect, `organizer_earnings` all
  remain per-org (INV-3/INV-4 untouched). The company is an umbrella for **access + consolidated
  reporting**, not a tenant boundary for data.
- The **org switcher UI is already forward-compatible** — a company-admin simply sees all child orgs
  in it; a scoped employee sees only theirs. No UI rework.

**Decide at build time (not now).**
- **Payouts:** keep **per-org Stripe Connect** (child venues are typically separate legal/bank
  entities); the company is a **consolidated reporting** umbrella — money still flows per-org.
- **Config inheritance:** fee/branding could be set at the company level and inherited/overridden
  per org.

**Rationale.** Keeps INV-3 and the money/inventory invariants intact while making "enterprise"
multi-venue operators a purely additive feature. The permission model (ADR-007, data-only roles) was
built for exactly this kind of scope extension.

---

## 4. Bounded Contexts (Modules)

Each is a NestJS module with its own internal model and a public provider interface.
**No module reads another module's tables directly** (HR-2). Cross-module communication
is via injected interfaces + domain events.

| Context | Owns | Notes |
|---|---|---|
| **Identity & Orgs** | users, organizers (tenants), members/roles, auth | Multi-tenant root. Every domain row is tenant-scoped (INV-3). |
| **Catalog** | events, ticket types (GA/VIP/…), pricing, publish state | The organizer's authoring surface. |
| **Inventory & Orders** | reservation state machine, carts, holds, orders | **Contention-critical core.** Stays in monolith; scaled, never split. |
| **Settlement (Payments & Payouts)** | charges, refunds, marketplace splits, payouts, `organizer_earnings` | Only place the Stripe SDK may be called (HR-1). |
| **Fulfillment** | issued tickets, QR/barcodes, transfers, door scan/validation | Post-purchase + scanning app. Extraction seam. |
| **Notifications** | email/SMS confirmations, reminders | Async, queue + workers. Extraction seam. |
| **Discovery** | public search, event pages, SEO | Read-optimized. Extraction seam. |
| **Marketing** | conversion funnel, marketing consent (HR-9), optional post-purchase survey | Can't-backfill capture layer (Phase 5). Funnel captured for everyone (passive); consent rides account/profile + post-purchase nudge, person-demographics on the account profile — never the checkout. Exposes `MarketingProvider` write seam; reads catalog for tenant. Dashboards later. |

> **Operational surfaces (not data-owning contexts).** The **platform-admin console** and
> **customer-support dashboard** own no tables. They act on the contexts above strictly through
> those modules' public providers / events (HR-2) — a support refund calls `settlement.refund`; a
> suspension goes through `identity`. Every privileged action is written to a shared **append-only
> audit log** (INV-9, ADR-012). **Buyer self-service** (order lookup, my-tickets, transfer, refund
> request) rides the `identity` GUEST→REGISTERED model (§4.2). These ship in **Phase 6**.

### 4.1 Authorization model (RBAC)

Three actor scopes; "organizer" is membership in an organization, not a flat role:

| Actor | Scope | Belongs to a tenant? |
|---|---|---|
| **Platform Admin** | Global | No — spans all tenants. Internal staff. |
| **Buyer** | Global | No — consumer identity, purchases tickets. |
| **Organizer** | **Per-organization** | Yes — a member of an org, holding a role within it. |

**Data model (Identity & Orgs context):**

```
user                    ( id, email, ... )                         -- a person; one identity
organization            ( id, name, ... )                          -- a tenant
organization_membership ( user_id, organization_id, role_id )      -- user's role WITHIN an org
role                    ( id, key, name, scope )                    -- e.g. 'org.owner' (scope=ORG),
                                                                    --      'platform.admin' (scope=PLATFORM)
role_permission         ( role_id, permission_key )                -- bundle of capabilities
-- permission catalog (e.g. 'event:publish', 'payout:view', 'ticket:scan') = typed constants in code
```

Notes:
- A user may belong to **multiple organizations** with a **different role in each** (agencies/
  promoters). Membership is the join, not a column on `user`.
- **Buyers** have no membership row. **Platform admins** hold a platform-scope role (or a
  membership against a synthetic platform org — decide at build time; either fits this model).
- The authorization check is always `can(actor, permission, scope)` resolving membership →
  role → permissions for the relevant org. **Never** branch on a role key in business logic
  (INV-6).

**v1 vs. later (no rework to add tiers):**
- *Seed now:* `platform.admin`, `org.owner` (the self-serve signup creates an org + owner
  membership), and the buyer path (no membership). That covers admin / organizer / buyer.
- *Add later as pure data:* `org.manager`, `org.staff`, `org.scanner`, etc. — each a `role`
  row plus `role_permission` mappings. No code change, because code already checks
  permissions.
- Org **plan tiers** (Free/Pro/Enterprise feature entitlements) are a *separate, orthogonal*
  axis and explicitly out of scope for now; if added later they live as entitlements on
  `organization`, not as roles.

### 4.2 Buyer identity & guest checkout

Buyers can purchase **without creating an account** (guest checkout), then optionally claim
a real account later. This is the highest-conversion path for ticketing and is built in
from the start.

- A `user` row represents any person; a buyer has **no** `organization_membership`.
- Buyer lifecycle state:
  - **GUEST** — created at checkout from a captured email; `external_auth_id` is null.
  - **REGISTERED** — linked to a Clerk identity (`external_auth_id` set), via passwordless
    or social login.
- **Email is the buyer anchor.** At checkout we **find-or-create** a buyer `user` by
  normalized email; the order references that `user`. Tickets are delivered to that email
  regardless of registration state.
- **Claiming / merge:** when someone authenticates via Clerk with an email matching an
  existing GUEST `user`, we link `external_auth_id` to that same `user` (merge), preserving
  all prior orders and tickets (INV-7). The passwordless flow doubles as email verification
  at that point.
- **Tradeoff noted:** a guest email is captured but not necessarily verified at purchase
  time (deliberate, to minimize friction). Deliverability and later claiming rely on it;
  dedup/merge is on normalized email.

---

## 5. Repository Layout (concrete)

Monorepo, end-to-end TypeScript. Illustrative — adjust as it grows, but keep module
isolation intact.

```
/apps
  /api            # NestJS modular monolith
    /src
      /modules
        /identity        # Identity & Orgs context — ONLY module importing the Clerk SDK
        /catalog         # Catalog context
        /ordering        # Inventory & Orders context (holds, orders, state machine)
        /settlement      # Payments & Payouts — ONLY module importing the Stripe SDK
        /fulfillment     # Tickets, QR, transfers, scan/validation
        /notifications   # Async senders + workers
        /discovery       # Public search / read models
      /shared            # cross-cutting: domain-event bus, queue interface, idempotency, money type, errors
      /db                # Drizzle schema (src/db/schema/*.ts, one file per context) + generated migrations
      main.ts
      worker.ts          # pg-boss worker entrypoint (sweeper, fulfillment, notifications)
  /web            # Next.js (buyer site + organizer dashboard)
/packages
  /contracts      # Shared DTOs / API types consumed by both api and web
/docs
  architecture.md # THIS FILE — source of truth
```

**Module boundary rule (enforced):** a module may import another module's *public
provider interface* (exported from its module file) but never its entities, repositories,
or internal services. Prefer domain events for side effects that cross contexts.

---

## 6. The Reservation Lifecycle (core state machine)

Everything in the purchase path hangs off this.

```
AVAILABLE → HELD (timer, ~10 min) → RESERVED (payment in flight) → SOLD
                  │ expire                    │ fail/timeout
                  ▼                           │
              AVAILABLE  ←────────────────────┘
```

**Invariant (INV-1).** Inventory is decremented from `available` at the **HELD**
transition — *before* payment succeeds — and released automatically on expiry, payment
failure, or abandonment. Overselling almost always comes from decrementing only at
payment time. **Never** treat "available" and "paid" as the only two states.

**Seam note.** The virtual queue (future) gates `AVAILABLE → HELD`.

**Hold timer.** Default **10 minutes**, configurable per event. Expired holds are released
by the sweeper (§7.5).

---

## 7. Checkout Saga (detailed)

This is the correctness centerpiece. It is where **overselling** and **double-charging**
creep in. Implement exactly to this spec.

### 7.1 Inventory data model (the contended row)

```
ticket_type      ( id, event_id, name, price_cents, currency, taxable, ... )
ticket_inventory ( ticket_type_id PK→ticket_type, total INT, sold INT, held INT )
   -- available is DERIVED: total - sold - held   (never stored)
   -- ONE row per ticket type = the row that gets hot for a hot event
hold        ( id, hold_group_id, ticket_type_id, qty, status, expires_at, ... )
order       ( id, hold_group_id, buyer_id, status,
              subtotal_cents, discount_cents, tax_cents, fee_cents, amount_cents,  -- full breakdown, stored not derived
              currency, discount_code_id, utm_*, payment_intent_id, idempotency_key, ... )
   -- CHECK: amount_cents = subtotal_cents - discount_cents + tax_cents + fee_cents  (money-integrity guard)
order_events ( id, order_id, type, from_status, to_status, actor_user_id, ... )  -- append-only lifecycle trail
organizer_earnings ( order_id, organizer_id, gross_cents, fee_cents, net_cents, tax_cents )
```

**Business & operational tables (beyond the hot path).** The schema also carries the data a real
ticketing business needs for reporting, support, and compliance — built up-front so nothing needs
back-filling later:
- **Attendee vs buyer.** `tickets` records the purchaser (`buyer_id`) *and* the holder
  (`attendee_name/email/user_id`) — one buyer, many attendees, and the basis for transfers. An
  append-only **`ticket_scans`** log records every door scan (admit *and* reject), so "who actually
  checked in" and offline first-scan-wins reconciliation (INV-8) have a source of truth.
- **Marketing.** **`discount_codes`** (+ ticket-type applicability) and **`discount_redemptions`**
  give organizers promo codes with caps and per-code attribution; `orders.utm_*` captures channel.
- **Money & tax.** Per-order/-line **`tax_cents`** (ADR-011), payment card metadata
  (brand/last4/country, non-PCI) for support/fraud, **`disputes`** (chargebacks) and **`payouts`**
  for the books, and `refunds.initiated_by_user_id` for attribution.
- **Trust & ops.** Append-only **`audit_log`** (INV-9), a **`notifications`** delivery log (did the
  ticket email send?), **`organization_invitations`** (staff + admin-invite-organizer), and
  user-level **`phone` / marketing consent / soft-delete + anonymization** (DSAR, Phase 6).

### 7.2 Idempotency mechanisms (use all three)

1. **Client idempotency keys** on `POST /holds` and `POST /orders`: client sends an
   `Idempotency-Key` header; an `idempotency_keys` table stores (key, request hash,
   stored response, status). A NestJS interceptor returns the stored response on replay.
   Prevents double-submit / double-click from creating duplicate holds or orders.
2. **Stripe idempotency keys** on every mutating Stripe call, derived from the order id.
   A retried PaymentIntent creation returns the same intent — never a second charge.
3. **Webhook idempotency**: persist processed Stripe event ids; guard every state
   transition with a status check in the `UPDATE ... WHERE status = <expected>` clause so
   a transition can only happen once even under duplicate/retried webhooks.

### 7.3 Happy path (three phases)

**Phase 1 — Create hold (`AVAILABLE → HELD`).** Single Postgres transaction:
- For each line item, atomic conditional update:
  ```sql
  UPDATE ticket_inventory
     SET held = held + :qty
   WHERE ticket_type_id = :id
     AND (total - sold - held) >= :qty;   -- 0 rows affected ⇒ insufficient ⇒ abort tx
  ```
- Insert `hold` rows with `expires_at = now() + interval '10 minutes'` under one
  `hold_group_id`. Commit. Return the hold group + expiry.

**Phase 2 — Create order + PaymentIntent (`HELD → RESERVED`).**
- Validate the hold group is still live (not expired). If expired → reject; re-hold.
- **Resolve the buyer:** use the authenticated `user`, or for guest checkout
  find-or-create a buyer `user` by normalized email (§4.2). The order references this
  `buyer_id`.
- Insert `order` (status `PENDING_PAYMENT`) in a transaction. **Compute all amounts
  server-side** (never trust client amounts). Write `organizer_earnings` (INV-4). **Flip the
  group's holds `ACTIVE → RESERVED` and extend their timer to the payment window (~20 min,
  longer than the 10-min HELD timer)** so the expiry sweeper (§7.5, ACTIVE-only) cannot
  release inventory while payment is in flight. Commit.
- **Outside any DB transaction** (HR-4), call Stripe to create a PaymentIntent —
  destination charge: `application_fee_amount` = platform fee, `transfer_data.destination`
  = organizer's connected account; idempotency key = order id. Store `payment_intent_id`
  on the order. Return `client_secret` to the frontend.

**Phase 3 — Finalize (`RESERVED → SOLD`).**
- Frontend confirms the PaymentIntent directly with Stripe (Stripe.js / PaymentElement).
- The **Stripe webhook `payment_intent.succeeded` is the authoritative completion
  signal** (HR-5). On receipt: verify signature → look up order by `payment_intent_id`
  (idempotently) → in **one** transaction move inventory `held → sold` for the line items
  (`held = held - qty`, `sold = sold + qty`) and set order `PAID` (guarded by
  `WHERE status='PENDING_PAYMENT'`) → **and, in the same transaction, enqueue the
  `issue-tickets` and `send-confirmation` jobs via pg-boss** → commit.
- Finalize is driven off each hold's status: **still `RESERVED`** → move `held → sold`;
  **already released** (rare — the payment window lapsed and the reservation sweeper ran
  first) → **re-acquire from `available`** (oversell-proof), and if none remains throw
  `InventoryUnavailableError` to roll the tx back (Stripe re-delivers; F5
  reconciliation/refund resolves it). **Never oversell.**
- The enqueued jobs run in the worker: Fulfillment issues tickets/QR (idempotently),
  Notifications sends confirmation. Because enqueue is transactional with the `PAID`
  write (HR-6), a paid order can never be left without its follow-up work, and no job
  fires before commit. **Never issue tickets before the webhook confirms.**

### 7.4 Failure modes — required handling

| # | Scenario | Required handling |
|---|---|---|
| F1 | Insufficient inventory at hold | Atomic conditional update affects 0 rows → abort tx → `409`. Nothing held. |
| F2 | Hold expires before payment starts | Expiry sweeper releases the still-`ACTIVE` hold (`held -= qty`); paying an expired hold is rejected, re-hold (may be sold out). Once an order is created the holds are `RESERVED` with an extended timer, so the expiry sweeper skips them — they're reclaimed only by the reservation sweeper after the payment window (§7.5). |
| F3 | PaymentIntent create times out / client retries | Stripe idempotency key (order id) returns same intent — no double charge. |
| F4 | Card declined (`payment_intent.payment_failed`) | Order → `PAYMENT_FAILED`. **Keep the hold until expiry** so buyer can retry another card. |
| F5 | **Charge succeeds at Stripe but our DB commit fails** | Stripe retries the webhook (up to ~3 days). Idempotent handler completes `held→sold` + fulfillment on retry. If the reserved hold was already released first, finalize **re-acquires from `available`** or, if sold out, throws `InventoryUnavailableError` to roll back (retry → reconcile/refund) — never oversell. Reconciliation alert if a succeeded PI has no `PAID` order past a threshold. |
| F6 | Duplicate / retried webhooks | Processed-event-id table + status-guarded `UPDATE` make the transition exactly-once. |
| F7 | Double-submit checkout | Client idempotency key → one order per hold group. |
| F8 | Buyer abandons after hold / mid-payment | Still `ACTIVE` → expiry sweeper releases it. `RESERVED` (started payment, never paid) → reservation sweeper reclaims it after the payment window. Either way inventory returns to available. |
| F9 | Oversell race | Impossible: atomic conditional update serializes concurrent holds on the row. |
| F10 | Refund / event cancellation | `settlement.refund` → Stripe refund (reverses fee + transfer). On `charge.refunded` webhook, update order/earnings; return inventory to available **only** per policy (e.g. cancellation), not for a normal post-event refund. |
| F11 | Ticket issuance partially fails | Order stays `PAID`. Fulfillment is event-driven, idempotent (one ticket per line unit), and retried by the worker. |

### 7.5 Sweepers

Two scheduled pg-boss jobs return abandoned inventory to `available`, each releasing a hold
at most once via a status-guarded `UPDATE` (so a hold under an in-flight or completed payment
is never released):

- **`sweep-holds`** — expired **HELD** holds: for `hold` rows with `status='ACTIVE'` and
  `expires_at < now()`, mark `EXPIRED` and decrement `ticket_inventory.held`. Skips
  `RESERVED` holds (an order's payment is in flight on them).
- **`sweep-reservations`** — abandoned **RESERVED** holds: for `hold` rows with
  `status='RESERVED'` and `expires_at < now()` whose order never reached `PAID` (a not-`PAID`
  `EXISTS` guard), mark `EXPIRED` and decrement `held`. Reclaims inventory from checkouts that
  started payment but failed or were abandoned past the payment window.

---

## 8. Settlement Abstraction (the money seam)

Both payment models run the **identical checkout flow**; only money movement differs:

```
interface SettlementProvider {
  createCharge(order, paymentMethod) -> ChargeResult     // collect from buyer
  refund(charge, amount) -> RefundResult
  recordOrganizerEarning(order)                          // what the organizer is owed
  payout(organizer, period) -> PayoutResult              // move money to organizer
  onboardOrganizer(org) -> OnboardingState               // KYC / account setup
}
```

- **StripeConnectProvider (v1):** destination charge w/ application fee; `payout` ≈ no-op
  (Stripe pays on schedule); `onboardOrganizer` = Stripe hosted KYC.
- **MoRProvider (future):** charges to *our* account; `recordOrganizerEarning` writes to
  a ledger we own; `payout` runs our own transfers; `onboardOrganizer` = our KYC + bank
  verification.

**Cannot be fully hidden by the interface (real product/legal leaks, build only at MoR
adoption):** fund custody + double-entry ledger, chargeback liability, tax **remittance/filing**
(1099-K; sales-tax *filing*), refund timing, money-transmitter licensing. *(Sales-tax
**calculation + collection** is in v1 via ADR-011 — the seller-of-record organizer remits; only
filing/remittance machinery is MoR-era.)*

---

## 9. Scaling Strategy

| Stressor | Mechanism |
|---|---|
| Many concurrent buyers across many events | Stateless app tier, N instances behind a load balancer |
| Read-heavy discovery / event pages | Postgres read replicas + Redis/CDN caching; reads never hit primary |
| Geographic latency | CDN at the edge for pages/assets (US = one region) |
| Single hot event (concentration) | ADR-003 path: virtual queue + Redis decrement + horizontal app tier |
| Postgres write ceiling (far future) | Partition/shard by tenant or event — not near-term |

---

## 10. Invariants & Hard Rules

Non-negotiable. Coding agents: do not violate; flag instead.

- **INV-1** — Inventory decrements at `HELD`, not at payment. Auto-release on
  expiry/failure/abandonment. (§6)
- **INV-2** — Inventory writes are single-region / single-writer. (ADR-001)
- **INV-3** — Every domain row is tenant-scoped (belongs to an organizer). No un-scoped
  queries on tenant data.
- **INV-4** — Every order records an `organizer_earnings` row regardless of payment
  model. (ADR-002)
- **INV-5** — All money is stored/computed in integer minor units (cents); amounts are
  computed server-side only, never trusted from the client.
- **INV-6** — Authorization checks test **permissions** (e.g. `event:publish`), never
  hardcoded role names. Roles are data; adding an organizer tier must require no code
  change. (ADR-007, §4.1)
- **INV-7** — Every order and ticket is bound to a buyer `user` keyed by normalized email.
  A GUEST buyer can be claimed by a REGISTERED account with the same email **without losing
  order/ticket history** (merge, never duplicate). (ADR-008, §4.2)
- **INV-8** — A ticket is redeemable **at most once**. Online redemption is an atomic
  check-and-set; offline redemptions reconcile **first-scan-wins**, with later duplicates
  flagged for review. (ADR-009)
- **INV-9** — Every privileged or money-/PII-affecting action taken through an admin or support
  surface (refund, fee change, organizer suspension, impersonation, manual ticket issuance, PII
  export/delete) is recorded in the **append-only audit log**. (ADR-012)
- **HR-1** — **The Stripe SDK may be called ONLY inside the `settlement` module.** No
  exceptions.
- **HR-2** — No module reads/writes another module's tables directly. Use its public
  interface or domain events.
- **HR-3** — Do not build MoR machinery (ledger, payout engine, **tax remittance/filing**,
  custom KYC) until explicitly decided. Build only the interface + Connect adapter + earnings
  record. *(Sales-tax **calculation + collection** is in scope via ADR-011 — Stripe Tax inside
  `settlement`; only remittance/filing stays deferred.)*
- **HR-4** — **Never call Stripe (or any network service) inside an open Postgres
  transaction.** Commit DB work, then make the network call, then record the result.
- **HR-5** — Order/payment finalization is driven by the **Stripe webhook**, never solely
  by the client-side confirmation return (it can be lost). Webhook handlers are idempotent.
- **HR-6** — Cross-context side effects after a state transition (issue tickets, send
  email, etc.) are **enqueued transactionally** (in the same tx as the state write) via
  the queue, never fired inline. Jobs must be idempotent and safe to retry.
- **HR-7** — The **Clerk SDK may be called ONLY inside the `identity` module**, behind the
  `IdentityProvider` interface. Authorization decisions are always made by our RBAC (§4.1),
  never delegated to the auth provider; Clerk's Organizations feature is not used.
- **HR-8** — The **ticket signing private key lives ONLY in the `fulfillment`
  module/service** and is never shipped to scanners or any client. Scanner apps receive
  **public keys only**. (ADR-009)
- **HR-9** — **No marketing message (email/SMS) is sent without a recorded, timestamped
  `GRANTED` consent row** for that `(buyer, organization, channel)`, and a later `WITHDRAWN`
  is honored before send. **Transactional** messages (receipts, ticket delivery, event
  updates) are not marketing and are exempt. Consent is captured at the source (checkout
  opt-in, preference center) with proof (opt-in text + IP), stored append-only so consent
  history is auditable. *Why now:* consent, **checkout demographics** (PII — governed by
  INV-9's PII export/delete + DSAR), and **funnel events** are can't-backfill data; their
  capture is a **Phase 5 exit criterion** even though the reports/CRM are later. Schema seed:
  `apps/api/src/db/schema/marketing.ts`.

---

## 11. Deferred to Implementation (not architecturally blocking)

All major architecture decisions are resolved (ADR-001 … ADR-010). The following are
intentionally left for build time — they are *detail*, not architecture, and none block
scaffolding:

- **Full permission catalog** — enumerate the concrete permission keys per context (the
  *model* is fixed in §4.1; the *list* is filled in as features land).
- **API contract specifics** — endpoint shapes / DTOs in `packages/contracts`.
- **Notification providers** — email/SMS vendor (e.g. Resend/SendGrid, Twilio).
- **Observability & CI/CD** — logging/metrics/tracing stack and deploy pipeline.
- **Organizer hierarchy (Company → Organization)** — a future parent-account layer for multi-venue
  operators (e.g. TAO Group → Omnia/Hakkasan). See **ADR-013**: deferred, additive when built (org
  stays the data-tenant; company is an access/rollup layer). Not in v1 (current customers run a
  single org).

---

## 12. Change Log

- 2026-06-26 — **Phase 9.1 (observability) — correlation id propagated HTTP→jobs (merged to `main`,
  PR #45).** Extends PR #43 across the process boundary: a request's correlation id now follows its
  work into the worker, so a checkout's `webhook → issue-tickets → send-confirmation` chain shares one
  id in the logs. The `outbox` gains a nullable `correlation_id` (migration 0020); `enqueueInTx`
  stamps the active `getRequestId()`; the relay carries it into the pg-boss job payload under a
  reserved key (`shared/queue/job-context.ts` — pg-boss delivers only `data` to handlers); the worker
  runs each job inside that correlation scope (`runWithJobCorrelation` → request-context ALS), so the
  job's logs and anything it enqueues in turn inherit the id (a fresh per-run id is generated when none
  was propagated — scheduled jobs/replays). The reserved key is stripped at the dead-letter
  persistence boundary so durable/replay payloads stay clean. Worker handlers refactored from the
  `captured(jobs⇒loop)` boilerplate to a single `job<T>(data⇒…)` wrapper. `/code-review` self-review
  applied. **Next 9.1:** log platform + alerting, OTel tracing, IR runbook, status page.
- 2026-06-24 — **Phase 9.1 (observability) — correlation IDs + structured JSON logging (merged to
  `main`, PR #43).** First 9.1 slice (code-only, no vendor). The per-request ALS context
  (`shared/request-context`) now carries a `requestId`: an inbound `x-request-id` is honored when sane
  (anchored charset/length bound → no log injection), else a UUID is generated; it's echoed on the
  `x-request-id` response header. Used for log/error CORRELATION only — never authz/audit identity —
  and best-effort until the deferred edge/locked-origin (9.0) lands. New `shared/logger.ts` subclasses
  Nest 11's native `json` ConsoleLogger to stamp `requestId` on every record (omitted outside a request
  scope); JSON in prod (or `LOG_FORMAT=json`), pretty in dev; wired in `main.ts` (app.useLogger +
  bufferLogs) and `worker.ts` (Logger.overrideLogger). `AllExceptionsFilter` surfaces `requestId` in
  the 4xx/DomainError/500 envelopes + tags the Sentry event (no PII; `sendDefaultPii` stays false).
  Live-verified (boot + JSON logs + header echo). `/code-review` self-review applied. **Next 9.1:**
  propagate the id HTTP→jobs (outbox), then a log platform + alerting + OTel tracing + IR runbook +
  status page.
- 2026-06-24 — **Phase 9.6 (delivery resilience) — FallbackMailProvider (merged to `main`, PR #41).**
  The ticket *is* the email, so a primary-ESP send failure must not silently strand a buyer. New
  `FallbackMailProvider` composes a primary + secondary `MailProvider` behind the existing seam:
  `send()` tries the primary and, on failure, falls back to the secondary (Sentry-alerts so the
  outage stays visible); if BOTH fail it rethrows so the worker retries → dead-letters (job never
  lost). `verifyWebhook` stays on the primary (it owns the Svix signing secret). `create-mail-provider`
  wraps the primary only when a secondary is configured; with none (default today) the primary is
  returned unwrapped, so the wrapper is inert until a concrete second transport is added.
  `createSecondaryMailProvider()` is the documented extension point — **TODO:** an SMTP/nodemailer
  provider there activates cross-provider failover (decision: wrapper now, provider later). No schema
  change, no new dependency, no live-path behavior change today.
- 2026-06-24 — **Phase 9.6 (queue reliability) — dead-letter replay endpoint (merged to `main`, PR
  #40).** Completes the retry/dead-letter work (PR #34): a job that exhausted its retries and landed in
  `dead_letter_jobs` was inert. New platform-admin surface `GET /admin/dead-letter` (filter by
  queue/resolved) + `POST /admin/dead-letter/:id/replay`. Replay re-enqueues the original payload
  through the **transactional outbox** (HR-6 — the API never talks to pg-boss directly; the worker relay
  drains it), stamps `resolved_at`, and audit-logs `dlq.replay` (INV-9, carrying the payload's
  `organizationId` for org-scoped traceability INV-3) — all in one tx, `FOR UPDATE` on the row. Guards:
  row exists, not already resolved (no double replay), queue is a known durable job (unknown queues
  never silently re-enqueued). New data-only perms `dlq:view`/`dlq:replay` (INV-6, platform.admin via
  `Object.values(PERMISSIONS)`), both MFA-gated. `/code-review` self-review applied (NaN-`limit` guard,
  audit org scope, idempotency-comment accuracy). No schema change (`dead_letter_jobs` since `0019`).
  **This closes out Phase 9.6 (money-safety & delivery) — substantively complete.**
- 2026-06-24 — **Phase 9.6 (MFA enforcement) — 2FA required for privileged actions (merged to `main`,
  PR #38).** The Clerk provider reports `twoFactorEnabled` (HR-7, no extra call) → `Principal.mfaEnabled`
  (set in AuthGuard from the verified session; defaults false everywhere else). The `PermissionsGuard`,
  after authorizing, demands MFA for sensitive permissions — safe-by-default policy in `mfa.ts` (every
  permission requires MFA except a small read/scan allowlist). Env-gated (`MFA_ENFORCEMENT=on`, default
  OFF) for staged rollout (enrol admins/organizers in Clerk first, else they'd be locked out of
  sensitive actions). A gated request gets 403 `mfa_required`; sign-in + read-only stay open. Platform
  admins are NOT exempt (gate runs after the can() bypass). `/code-review` clean (no bypass/lockout).
  **To activate:** enable MFA in Clerk + enrol, then set `MFA_ENFORCEMENT=on`.
- 2026-06-24 — **Phase 9.6 (rate limiting) — Redis-backed, global across replicas (merged to `main`,
  PR #36).** The limiter was in-memory/per-instance (real limit = N× the configured value with N
  replicas). New store seam (`shared/rate-limit.store.ts`): in-memory for dev/tests, Redis-backed when
  `REDIS_URL` is set (already provisioned). The guard keys by `bucket:ip` (holds/orders/consent/funnel)
  and delegates to the shared store. `RedisRateLimitStore` uses an atomic INCR+PEXPIRE Lua and **fails
  OPEN** (a Redis outage/timeout allows the request — never blocks checkout; `enableOfflineQueue:false`
  + `commandTimeout:1000`). `clientIp` switched to `req.ip` (de-spoofed via the 9.0a trust-proxy) so
  forged X-Forwarded-For can't dodge per-IP limits. `/code-review` clean (fail-open verified; added
  commandTimeout + guard tests). Activates automatically on deploy (REDIS_URL set on the API service).
- 2026-06-24 — **Phase 9.6 (queue reliability) — retry + dead-letter handling (merged to `main`, PR
  #34).** Money/delivery jobs got NO retries before (a transient blip failed them permanently). Now
  the idempotent durable jobs (issue-tickets, send-confirmation, cancel-event-refunds, revoke-tickets)
  retry 5× with backoff, then **dead-letter**: each has its own pg-boss dead-letter queue whose handler
  persists the payload to a new `dead_letter_jobs` table (migration `0019`) + Sentry-alerts, so an
  exhausted job is visible + replayable, never silently lost. `send-invitation` uses `retryLimit 0`
  (not idempotent → dead-letter on first failure, no duplicate invite emails). Safe under retry because
  the jobs are idempotent (unique indexes / status guards / Stripe idempotency keys), verified by
  `/code-review`. Replay (admin re-enqueue from `dead_letter_jobs`) is a tracked follow-up.
- 2026-06-24 — **Phase 9.6 (kill switch) — global maintenance mode (merged to `main`, PR #32).**
  Incident safety valve: a platform admin can halt ALL new holds/orders platform-wide without a deploy
  (distinct from per-org suspend). Cross-cutting `platform_flags` table (migration `0018`) +
  `shared/platform-flags.ts` (admin writes, ordering reads; HR-2, like the audit log). New PLATFORM-scoped
  `platform:maintenance` permission (data-only, INV-6; auto-granted to platform.admin). `GET/POST
  /admin/maintenance` (audit-logged INV-9, atomic with the toggle). `OrderingService.createHold`/
  `createOrder` throw 503 when on; the **Stripe webhook finalization path is deliberately NOT gated**
  (already-paid orders still finalize + issue tickets during maintenance) — documented inline.
  `/code-review` clean (gate placement, RBAC, audit atomicity, HR-2 verified).
- 2026-06-23 — **Phase 9.6 (tenant isolation) — INV-3 data-layer test suite (merged to `main`, PR #30).**
  Test-only. Second line of defense beyond the authz chokepoint (`can()`/`PermissionsGuard`, covered in
  `identity.test.ts`): `apps/api/src/tenant-isolation.test.ts` proves the org-scoped service/query paths
  themselves refuse another org's data — catalog `getEventDetail`/`updateEvent` (→ NotFound), reporting
  `getOrderDetail` (→ null), refund `refundOrder` (→ NotFound before reaching settlement). Each pairs an
  owner-org positive control with the cross-tenant denial.
- 2026-06-23 — **Phase 9.6 (delivery reliability) — bounce/complaint suppression (merged to `main`,
  PR #27).** The ticket is the email, so a silently-failing send strands a paid buyer. New
  `MailProvider.verifyWebhook` seam (Resend signs via Svix; both SDKs stay in notifications, HR-2) →
  provider-neutral `MailEvent`. New public, signature-authed `POST /webhooks/resend` records
  delivered/bounced/complained on the notifications row and, on a hard bounce/complaint, adds the
  address to a new `email_suppressions` table (migration `0017`; transient bounces never suppress).
  `send-confirmation` checks suppression before sending (never re-mail a dead/complaining address — a
  blocked domain would stop every buyer's tickets; suppressed paid buyers are flagged + self-serve at
  `/account/tickets`). Sentry alerts on ticket-bearing bounce/complaint. `/code-review` clean (webhook
  sig + PII path verified). **Set `RESEND_WEBHOOK_SECRET` + point a Resend webhook at
  `/api/webhooks/resend` to activate.** Fallback mail provider deferred.
- 2026-06-23 — **Phase 9.6 (first slice) — reconciliation safety-net for lost payment webhooks
  (merged to `main`, PR #25).** Order finalization is webhook-driven (HR-5); a dropped
  `payment_intent.succeeded` would strand a paid order in PENDING_PAYMENT forever. New scheduled job
  (every 15 min) `reconcilePendingPayments` polls Stripe via a new read-only
  `SettlementProvider.retrievePaymentIntent` (HR-1: Stripe stays in settlement; HR-4: network outside
  tx) and replays finalization for succeeded PIs through the **same** `processed_webhook_events`
  dedup + `markOrderPaid` status guard — fully idempotent (a late real webhook is a no-op),
  oversell-proof (re-acquire guard → `diverged`, never oversells), amount-checked (INV-5 →
  `mismatched`). Recovered orders still get tickets/email via `markOrderPaid`'s outbox enqueue.
  Sentry alerts on recovered (webhook delivery failing) / diverged (paid-but-sold-out, needs refund) /
  mismatched (amount anomaly). `/code-review` money-path pass (oversell + idempotency verified; 2
  hardening fixes applied). **Remaining 9.6:** ticket-delivery reliability, dead-letter handling, MFA
  enforcement, Redis-backed rate limiting, kill switch, tenant-isolation test suite.
- 2026-06-22 — **Phase 9.0d audit-log IP + user-agent (merged to `main`, PR #23).** INV-9 forensics:
  an **AsyncLocalStorage** request context (`shared/request-context.ts`, `requestContextMiddleware`
  registered after `configureHardening` so `trust proxy` applies) carries the **de-spoofed client IP +
  user-agent**; `recordAudit` reads it as a fallback (explicit wins), so every privileged action is
  attributed without threading the request through services. New `user_agent` column (migration
  `0016`). The five `clientIp` helpers now use `req.ip` instead of the spoofable raw `X-Forwarded-For`.
  Sets up the correlation-id seam for 9.1. **Decision pending (documented at `dsar.service.ts`):** the
  append-only audit log now holds PII (ip/UA); DSAR erase doesn't scrub it (would break INV-9 append-
  only) — retained under GDPR Art. 17(3), to confirm with counsel + a retention policy.
- 2026-06-22 — **Phase 9.0c supply-chain scanning (merged to `main`, PR #10).** CI now fails on
  high/critical npm advisories via **audit-ci** (`audit-ci.jsonc`, documented allowlist); **Dependabot**
  opens weekly grouped update PRs; **gitleaks** (plain CLI, GHAS-independent) blocks committed secrets.
  Fixed the **multer DoS** highs via a root `overrides: multer ^2.2.0`. The **Drizzle SQLi** advisory
  (GHSA-gpj5-g38j-94v9) is allowlisted with rationale (near-nil exposure — identifiers static, values
  parameterized) and tracked for a dedicated breaking-upgrade PR. **CodeQL/SAST deferred:** repo is
  private without GitHub Advanced Security, so GitHub-native code scanning is unavailable — revisit with
  a GHAS-free SAST (Semgrep CLI) or if the repo goes public.
- 2026-06-22 — **Phase 9.0b Sentry error tracking + tracing (merged to `main`, PR #8).** Error
  monitoring + sampled tracing + cron monitoring across API, worker, and web, behind the
  `SENTRY_DSN` / `NEXT_PUBLIC_SENTRY_DSN` seam (no-op when unset). API + worker share
  `apps/api/src/instrument.ts` (imported first so auto-instrumentation patches the runtime);
  `AllExceptionsFilter` reports only unexpected 500s (expected 4xx not sent — clean signal); the
  worker captures money/delivery job failures (`captured()` re-throws so pg-boss still retries) and
  sends Sentry **cron check-ins** on the two scheduled sweeps (`monitored()` — a stalled hold sweeper
  means held inventory never releases). Web uses `@sentry/nextjs` (client/server/edge + `global-error`
  capture; `next.config` wrapped — source-map upload deferred to the `SENTRY_AUTH_TOKEN` follow-up).
  `release` stamped from the git SHA (RENDER_GIT_COMMIT / VERCEL_GIT_COMMIT_SHA) for suspect-commits;
  `sendDefaultPii: false` everywhere; `tracesSampleRate` guarded against a malformed env value. GitHub
  repo connected to Sentry. `/code-review` pass (2 reviewers; 2 fixes applied, 2 defense-in-depth items
  tracked — a `beforeSend` PII scrubber + per-env DSNs). DSN set on Render (API+worker) + Vercel.
- 2026-06-22 — **Phase 9.0a HTTP hardening (merged to `main`, PR #6).** First Phase-9 slice. At
  bootstrap (`apps/api/src/shared/http-hardening.ts` `configureHardening`, factored out of `main.ts`
  for e2e-testability): **helmet** security headers (CORP relaxed to cross-origin so the web app can
  load API assets), an env-driven **CORS allowlist** (`CORS_ORIGINS`; off by default — web calls
  same-origin via its proxy), **trust proxy** so `req.ip`/XFF is the real client (Render now,
  Cloudflare later; malformed `TRUST_PROXY_HOPS` warns + falls back to 1), and a **body-size limit**
  (`BODY_LIMIT`, default 1mb) that **preserves the Stripe webhook raw body (HR-5)**. Wired globally in
  `AppModule`: a **ValidationPipe** (`transform`+`whitelist`; `forbidNonWhitelisted` deliberately off
  until DTOs land — a no-op for today's inline-typed bodies) and an **`AllExceptionsFilter`** giving
  one consistent error envelope that never leaks stack/PII (maps `DomainError` codes → status, passes
  `HttpException` through, unknown → generic 500 logged server-side; F5 webhook re-delivery preserved).
  New deps: helmet, class-validator/-transformer; @nestjs/testing + supertest enable the first e2e
  test. 10 new tests (exception-filter unit + hardening e2e incl. the raw-body regression). Verified
  via a `/code-review` pass (2 reviewers, no correctness bugs). Also recorded the **uniform dev process
  + autonomous-delivery** workflow (`docs/development-process.md`, PR #5) and the Phase-9 plan
  refinements (slices 9.6 money-safety/delivery + 9.7 legal baseline; re-sequenced).
- 2026-06-20 — **Phase 8 production-UI build-out + catalog features (merged to `main`).** Organizer
  dark **Studio dashboard v1** (9 sections) + **Tier-1 "Pulse" reporting** (Recharts; new ordering
  read endpoints `/reports/timeseries` + `/reports/ticket-type-sales` + `/orders/:id` + per-event
  inventory `/events/summary` + `/orgs/:id/members`). **All surfaces migrated to the design system;
  the entire `(legacy)` route group is deleted** (scanner → dark `(scan)`, admin → dark `(admin)`,
  invite → `(studio)`). Fixed a **scanner service-worker** scope bug (it was caching the whole app
  stale — now scoped to `/scan` + a self-heal guard). New catalog features: **venue Google-Places
  autocomplete** (`venues.google_place_id`, migration `0013`); **event artist lineup** —
  `event_performers` (migrations `0014`/`0015`), Spotify EMBED (paste-a-link, top-tracks player) +
  the **full Spotify API** via a new env-gated **`ArtistProvider` seam** (`shared/artists`,
  client-credentials, server-side; `GET /orgs/:id/artists/search`), enriching image/genres on add;
  `NullArtistProvider` fallback keeps it manual-only when unconfigured (HR-2 clean — discovery reads
  performers via the catalog seam). Env: `SPOTIFY_CLIENT_ID/SECRET`, `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY`.
- 2026-06-20 — **Attendee demographics captured at signup (migration `0012`).** Refines the Phase-5
  data-collection plan (which earmarked demographics for the account profile): we now capture them
  **immediately after account creation** to maximize early, can't-backfill collection for analytics +
  targeted marketing. New nullable `users.date_of_birth` (DOB, not age — exact age-at-event, never
  stale, enables 21+/18+ age-gating) + `users.gender` (enum incl. `PREFER_NOT_TO_SAY` as a real
  captured value). `GET/PATCH /me/profile` extended (DOB validated: real past date, age 13–120; gender
  validated against the enum); both scrubbed by GDPR erasure (`anonymizeUser`). Web: a skippable
  post-signup prompt on the **attendee** surface (`DemographicsOnboarding`, Clerk-gated, "skip for now"
  suppresses for 7 days) + the same fields on the profile preference center. **Attendee-only** (buyers
  are the event-analytics demographic; organizers excluded). Decisions (user, 2026-06-20): DOB ·
  skippable-but-prominent · attendees-only. Account-level `marketing_consent` still stamps
  `marketing_consent_at` (HR-9 provenance); per-org consent remains the separate append-only log.
- 2026-06-20 — **ADR-013 recorded (planning — no code).** Documented the deferred **Company →
  Organization → Event** hierarchy for future multi-venue operators (e.g. TAO Group → Omnia/Hakkasan):
  the Organization stays the data-tenant (INV-3); a Company is an additive access + rollup layer
  above it, with a `COMPANY` role scope that fans out to child orgs (data-only per INV-6). **Not in
  v1** — current customers run a single org and we ship flat. Cross-linked in §11. (Part of the
  Phase-8 organizer Studio work — built the dark dashboard v1 + Tier-1 "Pulse" reporting; this ADR
  captures the org-hierarchy question that surfaced while reviewing the group switcher.)
- 2026-06-18 — **Phase 6 slice 7 — DSAR + guarded Connect reset (branch `phase-6-dsar-connect`); Phase 6
  backend COMPLETE.** The final two trust/compliance backend slices (ADR-012):
  - **Guarded "reset Connect account"** — `POST /admin/orgs/:orgId/connect/reset` (`connect:reset`,
    platform.admin). `ConnectService.resetConnectAccount` reads the connected account's balance via a
    new `SettlementProvider.getAccountBalanceCents` (Stripe `balance.retrieve`, HR-1/HR-4) and **refuses
    if any balance remains** (money-safety — never orphan funds); otherwise identity clears the binding
    + capability flags (`resetConnectAccount` seam) so the org re-onboards fresh. Audit `connect.reset`.
  - **GDPR/CCPA DSAR** — `GET /support/users/:userId/export` (`pii:export`, support+admin) assembles a
    user's PII across contexts (identity profile, ordering orders, fulfillment tickets, marketing
    consent) through each seam (HR-2). `POST /support/users/:userId/erase` (`pii:erase`, **platform.admin
    only**) anonymizes in place — `anonymizeUser` scrubs identity PII + unlinks Clerk + sets
    `anonymizedAt`/`deletedAt`; `anonymizeAttendeePiiForBuyer` scrubs ticket attendee PII (the signed
    token stays, no PII, HR-8). Financial rows remain, de-identified. Both audit-logged (INV-9); the
    erase audit copies no erased PII (target is the internal user id).
  - Verified: API typecheck + nest build + 130 tests (`admin.test.ts` reset cases, `dsar.test.ts`) +
    import-lint all green.
  - **Phase 6 backend is complete.** Remaining Phase 6 is web-surface polish only (DSAR/reset-Connect
    are reachable via the existing /admin + a CS tool); the platform is feature-complete for Phase 7
    (hardening & launch).
- 2026-06-18 — **Phase 6 slice 6 — admin console + team-management web UIs (branch `phase-6-admin-web`).**
  The `apps/web` frontends for the already-merged admin/support + invitation backends (web-only — no
  API change):
  - **Platform-admin console `/admin`** (`AdminConsole`) — org lookup/search, suspend/unsuspend, fee
    override, and the append-only audit-log viewer. Client-gated on `isPlatformAdmin` (the API enforces
    the real platform-scoped authz; a non-admin gets 403s). Session-protected in middleware.
  - **Organizer team management** (`TeamPanel` on `/dashboard/:orgId`) — invite a teammate to a role
    (manager/staff/scanner), see pending invites with status, revoke; the one-time claim link is shown
    on create. Uses the slice-2 `/orgs/:orgId/invitations` API.
  - `useApi` gained `DELETE` (for revoke). Verified: web `tsc --noEmit` + `next build` (new `/admin`
    route, expanded org dashboard) green; API unchanged.
  - **Remaining Phase 6:** GDPR/CCPA DSAR; guarded "reset Connect account."
- 2026-06-18 — **Phase 6 slice 5 — attendee surface completion (branch `phase-6-attendee-finish`).**
  Finishes the registered-attendee experience (§4.2):
  - **`GET /me/tickets`** (fulfillment `MeTicketsService`/`MeTicketsController`) — the buyer's own
    issued tickets with event/type labels (catalog seam, HR-2) and a **server-rendered QR data URL**
    (reuses the email QR lib; the signed token is already public, HR-8) so the web needs no QR dep.
    Scoped to `principal.userId`.
  - **`GET`/`PATCH /me/profile`** (identity) — the attendee profile + account-level marketing
    preference (consent-at-profile; `marketingConsentAt` stamped on change). Per-org HR-9 consent stays
    the separate post-purchase nudge.
  - **Web `apps/web`:** account sub-nav (`AccountTabs`: Orders · Tickets · Profile), the **`/account/
    tickets`** page (QR display) and **`/account/profile`** preference center — all under the main-site
    attendee surface.
  - Verified: API typecheck + 126 tests (new `me-tickets.test.ts`, `profile.test.ts`) + import-lint; web
    `tsc --noEmit` + `next build` all green.
- 2026-06-18 — **Phase 6 slice 4 — registered-attendee surface (branch `phase-6-attendee-web`).** The
  attendee/organizer split the user emphasized: one Clerk identity, two non-overlapping surfaces with a
  context switch (§4.1/§4.2). Being both a buyer and an organizer stays allowed — the separation is
  contextual/routing, not account-type.
  - **Backend (4a):** `GET /me/orders` (ordering `MeService`/`MeController`) — the authenticated buyer's
    own purchase history (event title+date via the catalog seam, money breakdown, refunded total via
    settlement, HR-2). Scoped to `principal.userId`, auth-only (no org/permission scope); only real
    purchases (PAID/PARTIALLY_REFUNDED/REFUNDED) appear.
  - **Web (4b/4c, `apps/web`):** a context-aware `SiteNav` (main-site "Browsing" chrome vs `/dashboard`
    "Organizing" chrome, with a switch link each way); the attendee **`/account`** page ("My tickets" —
    GET /me/orders), session-protected in middleware; and the **`/invite`** claim page (the target of the
    emailed link from slice 2 — in-page Clerk modal sign-in, then POST /invitations/accept). Plain-CSS,
    no new deps.
  - Verified: API typecheck + 122 tests + lint:imports; web `tsc --noEmit` + `next build` (new /account,
    /invite routes) all green.
  - **Follow-ups (deferred):** `/me/tickets` with QR rendering; the profile/preference-center page
    (consent-at-signup); admin-console + team-management web UIs.
- 2026-06-18 — **Phase 6 slice 3 — customer-support surface + impersonation (branch `phase-6-admin-foundation`).**
  The CS dashboard backend (ADR-012), plus the authorization enabler it needed:
  - **Authorization model — platform-scoped non-admin roles.** `Principal` gains `platformPermissions`;
    `can()` does a platform-scoped check when a route has no org in scope (org-scoped business
    endpoints still require an org membership — INV-3). `buildPrincipal` routes every PLATFORM-scope
    role's permissions there (only `platform.admin` keeps the all-access bypass) and never exposes the
    synthetic platform org as a tenant. This lets operational roles exist below super-admin.
  - **`support.agent` role + `support:lookup`/`refund`/`reissue`/`impersonate` permissions**
    (data-only, INV-6; `platform.admin` auto-gets them). A support agent is NOT an org member and NOT
    a super-admin — it acts only through `/support`.
  - **`modules/support`** (owns no tables): `GET /support/orders[?query]` (order id or buyer email),
    `/support/orders/:id`, `/support/users[?email]`, `/support/users/:id` (the "view as" account read),
    `POST .../refund` (resolves the order's org, then the SAME settlement refund path organizers use),
    `POST .../resend` (re-enqueues the idempotent confirmation), and `POST /support/impersonations`.
    Cross-tenant order lookup added to ordering's reporting service (HR-2); identity grows
    `getUserById`/`findUserByEmail` PII read seams. Every action audit-logged (INV-9).
  - **Impersonation** (ADR-012: explicit, time-boxed, permission-gated, audit-logged): a stateless
    HMAC-signed grant (`imp_` Bearer, 15-min TTL, `IMPERSONATION_SECRET`) — no new table. The AuthGuard
    resolves it to the TARGET's principal (their powers, not the agent's) tagged with
    `impersonatorUserId`; tampered/expired tokens are rejected. `support.impersonate.start` is the
    audit trust record.
  - Verified: typecheck + nest build + 119 tests (new `support.test.ts`, `impersonation.test.ts` incl.
    a real AuthGuard drive) + import-lint all green.
- 2026-06-18 — **Phase 6 slice 2 — invitation & claim flows (branch `phase-6-admin-foundation`).**
  Organizer **team management** + **admin-initiated organizer onboarding** (ADR-012), on the existing
  `organization_invitations` schema (no migration). A token-based claim flow that reuses the §4.2/INV-7
  GUEST→REGISTERED convergent model:
  - **New org roles (data-only, INV-6):** `org.manager` (runs events: author/publish/cancel, view
    orders+payouts, refunds, scan — no member mgmt or Connect control) and `org.staff` (view + scan).
    Seeded via `ensureRolesSeeded` (render.yaml preDeploy). `INVITABLE_ORG_ROLES` = manager/staff/scanner
    (owner is reserved for founding member / admin onboarding). New permission `org:create` (admin-only).
  - **Invitations seam (identity `org.service`):** `createInvitationRow` (opaque single-use token,
    `randomBytes(32).base64url`, time-boxed 7d), `listInvitations`, `revokeInvitation`, and
    `acceptInvitation` — email-bound (the claimer's authenticated email must match the invite), binds a
    membership idempotently (`onConflict` on user+org), marks ACCEPTED, audit-logged (INV-9). Validation
    runs before the mutation tx so a stale invite is marked EXPIRED durably (a throw inside the tx would
    roll that back), with an in-tx re-check to close the read→write race.
  - **`InvitationsService`** wraps create in a tx with the email enqueue (HR-6, new `send-invitation`
    job + worker handler + `notifications` template) and the audit row. **`InvitationsController`**:
    `POST/GET/DELETE /orgs/:orgId/invitations` (`org:manage_members`) + `POST /invitations/accept`
    (auth-only, token-authorized). **Admin onboarding:** `POST /admin/orgs` (`org:create`) creates an
    ownerless org (audit `org.create`) + an `org.owner` invite; the owner still self-completes Connect
    KYC (no `charges_enabled` bypass).
  - Verified: typecheck + nest build + 110 tests (new `invitations.test.ts`: invite→enqueue+audit,
    claim binds role + merges by email, email-mismatch/double-claim/revoked/expired rejected, admin
    onboarding creates ownerless org + owner invite) + import-lint all green.
  - **Web follow-up (deferred to the apps/web slices):** the claim link points at
    `${WEB_APP_URL}/invite?token=…`; that page + the team-management UI are part of the org-dashboard
    web slice.
- 2026-06-18 — **Phase 6 started — admin/RBAC foundation slice (branch `phase-6-admin-foundation`).**
  First slice of Phase 6 (Admin, support & trust tooling). Establishes the platform-admin spine the
  console/CS dashboard will hang off, built per ADR-012 (operational surface, owns no tables — acts
  through providers, HR-2; every privileged write audit-logged, INV-9):
  - **New PLATFORM-scoped permissions (data-only, INV-6):** `org:view_all`, `org:suspend`,
    `org:fee_override`, `audit:view` — added to the catalog and auto-granted to `platform.admin`
    (which takes all permissions). Org roles get none, so an organizer can never suspend itself or
    read the cross-tenant audit log. `render.yaml` preDeploy (`migrate && seed`) inserts the new
    permission rows on deploy.
  - **Org suspension** (migration `0008`: `organizations.suspended_at` + `suspended_reason`, nullable,
    expand-safe). A suspended org may not **publish** (catalog gate) or take **new orders** (ordering
    gate, before the PaymentIntent) — existing tickets stay valid; money-safety gate alongside the
    Phase-5 `charges_enabled` gate. Surfaced on identity's `getConnectStatus` seam (`suspended`).
  - **Admin fee override** — sets/clears `organizations.fee_bps`/`fee_flat_cents`; the order path
    resolves the same event → org → default cascade (INV-5), so it's config, not code.
  - **`modules/admin`** (new operational module, no schema): `GET /admin/orgs`, `GET /admin/orgs/:orgId`,
    `POST /admin/orgs/:orgId/suspend|unsuspend`, `PATCH /admin/orgs/:orgId/fee`, `GET /admin/audit` —
    each `@RequirePermissions`-gated; suspend/unsuspend/fee writes record an audit row in the **same
    tx** as the effect (INV-9), fee override capturing before/after. Identity gains the provider
    functions (`suspendOrganization`/`unsuspendOrganization`/`setOrgFeeOverride`/admin org reads).
  - Verified: typecheck + 105 tests (new `admin.test.ts`: suspend blocks publish+sale, unsuspend
    restores, fee override flows to the resolved fee, audit rows written, only `platform.admin` holds
    the keys) + import-lint all green.
- 2026-06-18 — **Phase 5 money-ops core BUILT (branch `phase-5-money-ops`, 5 slices, all green; live
  Stripe verify pending).** The financial-operations layer, all behind the existing seams (Stripe only
  in `settlement`, HR-1; cross-context writes via providers/seams, HR-2; webhook-driven finalization,
  HR-5; transactional enqueue, HR-6):
  - **Connect onboarding + gate (Slice 1).** `SettlementProvider` gains `createConnectAccount` /
    `createAccountOnboardingLink` / `getAccountStatus`; `account.updated` syncs `charges_enabled` via a
    `settlement→identity` seam. `catalog.publishEvent` now refuses to put an event on sale until the org
    is cleared (`org.charges_not_enabled`). Migration `0007` (`organizations.connect_details_submitted`).
  - **Refunds (Slice 2).** `SettlementProvider.issueRefund` (Stripe `refunds.create`,
    `reverse_transfer`+`refund_application_fee` to unwind the destination charge, idempotent on order id).
    `POST /orgs/:orgId/orders/:orderId/refund` (`refund:issue`) → order `REFUNDED`/`PARTIALLY_REFUNDED`,
    the **first append-only `audit_log` writer (INV-9)**, and ticket revocation on a full refund (new
    `revoke-tickets` job — wires the long-pending "revoked ticket rejected at the door" leg). The
    `charge.refunded` webhook reconciles (covers dashboard-issued refunds). Per-order refunds don't
    restock inventory (F10).
  - **Event cancellation (Slice 3).** `POST /orgs/:orgId/events/:eventId/cancel` (`event:cancel`) marks
    the event CANCELLED, audits, and enqueues a `cancel-event-refunds` job that fully refunds every paid
    order (reusing the per-order path). `createHold` now gates on a PUBLISHED event.
  - **Reporting (Slice 4).** Ordering owns the report (orders carry the full money breakdown):
    `GET /orgs/:orgId/reports/sales` (incl. **sales-tax-collected**, ADR-011) and `GET /orgs/:orgId/orders`
    (`order:view`); refunded totals come from settlement, buyer emails from an identity seam. `apps/web`
    gains the organizer orders list + per-order **Refund** button + a **Cancel event** button.
  - **Disputes + payouts (Slice 5).** `charge.dispute.*` → `disputes` and `payout.*` → `payouts` are
    ingested (deduped, exactly-once) into the settlement tables; payouts map to an org via the Connect
    `event.account`. `GET /orgs/:orgId/payouts` (`payout:view`) + a "Recent payouts" panel. Disputes are
    ingested only (evidence/response workflow is Phase 6).
  - New permissions seeded to `org.owner`: `connect:manage/view`, `refund:issue/view`, `event:cancel`.
    101 tests green, import-lint clean. **Merged to `main`** (merge `b7221df`).
  - **Staging live-verify — ✅ COMPLETE (2026-06-18).** Confirmed end-to-end in Stripe **test mode** on
    staging: organizer **Connect Express onboarding** → `account.updated` flipped `charges_enabled` →
    the **publish gate** blocked before / opened after; **event cancellation** issued a **real Stripe
    refund** of a destination charge (`reverse_transfer`, full amount, `succeeded`); a **dispute**
    (`charge.dispute.created`, `needs_response`) and a **payout** (`payout.created`, `pending`) were
    ingested via the webhook. Two ops fixes landed during verify: `render.yaml` `preDeployCommand` now
    runs the **idempotent RBAC seed** after migrations (new permissions were stranded as 403s on first
    deploy), and the **worker** carries `STRIPE_SECRET_KEY` (cancellation refunds run there). Web:
    a **"Continue setup"** button so an organizer with incomplete Stripe verification isn't stranded.
    **Deferred follow-up:** a guarded "reset Connect account" path for a stuck account (Phase 6 admin —
    money-safety: don't orphan an account with a balance).
- 2026-06-18 — **Phase 4 staging live-verify — COMPLETE; Phase 3 exit criterion closed.** Full chain
  confirmed end-to-end on staging: paid order → signed-QR ticket issued with the **GCP Cloud KMS
  signer live** on `increment-worker` (`GCP_KMS_KEY_NAME` set; no longer the `LocalDevSigner`
  fallback) → email with QR delivered from a **real verified Resend domain** (off the
  `onboarding@resend.dev` test sender) → **door scan ADMITTED → re-scan DUPLICATE** (INV-8). The
  earlier blocker was worker Resend/KMS env, not code. The **Phase 3 exit-criterion e2e** (organizer
  signup → publish → guest purchase → confirmation + webhook 200) is also verified. **Phase 4 is fully
  complete.** The only Phase-4 behaviour not yet live-exercisable is the "revoked ticket rejected" leg,
  which has no HTTP trigger until Phase 5 wires refunds/cancellations to `FulfillmentService.revokeTicket`.
- 2026-06-17 — **Data-collection foundations ACTIVATED (Phase 5, branch `phase-5-data-collection`).**
  Wired `marketing.ts` into the schema barrel (migration `0006`, expand-only) and resolved the
  placement call left open on 2026-06-16: the three concerns live in **one new `marketing` bounded
  context** (§4) — not split across identity/discovery — exposing a `MarketingProvider` write seam.
  **Capture is split by data type, not lumped into "checkout":**
  - **Funnel (passive)** — captured for *everyone*, guest or registered, since it asks the buyer
    nothing. Ordering emits `HOLD_CREATED`/`PAYMENT_STARTED`/`PURCHASED` **through the seam** (HR-2,
    mirroring the `recordRedemption` pattern), **best-effort** so a capture failure is logged and
    swallowed — it can **never fail a sale** (the `inventory.ts` core is untouched). A public
    `POST /funnel` ingest takes top-of-funnel **client** steps (`EVENT_VIEWED/CHECKOUT_STARTED/
    ABANDONED`) with the tenant derived server-side; conversion steps are server-written only, so
    conversions can't be spoofed. `funnel_events.session_id` is nullable so webhook-emitted
    `PURCHASED` stitches via `order_id`/`hold_group_id`.
  - **Consent (HR-9) + demographics** are **deliberately NOT collected at checkout** — pestering a
    (usually guest) buyer for demographics mid-purchase is bad UX and tanks conversion (matches
    Tixr: demographics live in *My Profile*, door data is "collect after purchase"). Consent rides
    **account signup + a profile preference center + an optional post-purchase nudge** ("create an
    account to save your tickets & get updates"). The nudge is served by `POST /orders/:orderId/consent`
    (ordering owns the order, resolves buyer+org, records via the seam — HR-2); it only ever GRANTS
    (fail-safe) and the order id is an unguessable UUID. **Person-demographics live on the account
    profile** (Phase 6 buyer self-service). The seam's `recordConsent`/`recordCheckoutDemographics`
    are the primitives those flows call; `checkout_demographics` is reserved for an optional
    *post-purchase per-event survey* ("how did you hear about this event?"), never a checkout gate.
    Guests are still not a data black hole — we keep their email, purchase, and funnel path, and the
    GUEST→REGISTERED merge links it up if they register.
  - **`apps/web` wired (2026-06-17):** funnel beacons fire for every visitor — `EVENT_VIEWED` on the
    event page, `CHECKOUT_STARTED` on entering checkout, `ABANDONED` (sendBeacon on unload) if the
    buyer leaves the payment step without paying — with a persisted `sessionId` also passed to
    `/holds` + `/orders` so the server steps stitch. The confirmation page shows the post-purchase
    consent nudge. **Remaining:** consent at account signup + a profile preference center, and
    person-demographics on the profile — both ride the Phase 6 account surface (not built yet).
    Reporting/CRM dashboards remain later (Phase 5/6).
- 2026-06-16 — **Data-collection foundations + HR-9 (marketing consent).** Partner feedback
  surfaced demographics/funnel/CRM reporting wants; those *dashboards* are later, but their
  data can't be backfilled. Added **HR-9** (no marketing send without recorded consent;
  transactional exempt) and made consent capture + checkout demographics + funnel events a
  **Phase 5 exit criterion**. Design committed as a non-activated schema stub
  (`apps/api/src/db/schema/marketing.ts`: `marketing_consent` append-only, `checkout_demographics`
  PII, `funnel_events` stream) — deliberately kept out of the schema barrel so no migration is
  generated until Phase 5 wires it up. The bounded-context placement (one marketing module vs.
  consent→identity / funnel→discovery) is deferred to activation.
- 2026-06-16 — Phase 4 (Fulfillment) — **code-complete** (branch `phase-4-fulfillment`). Signed-QR
  ticket issuance, email delivery, and the offline door scanner, all behind seams so dev/tests run
  with no cloud accounts:
  - **Ticket signing (ADR-009/HR-8):** a `TicketSigner` seam in `modules/fulfillment` — `KmsTicketSigner`
    (**GCP Cloud KMS**, algorithm **`EC_SIGN_ED25519`** / PureEdDSA — the only file importing
    `@google-cloud/kms`, import-linted) vs an in-process `LocalDevSigner` (dev/tests), selected on
    `GCP_KMS_KEY_NAME`. *Decision: KMS = GCP Cloud KMS* (verified to support native Ed25519; AWS KMS
    also does as of Nov 2025 but the user has no AWS account — the seam keeps it swappable). The
    private key never leaves KMS; `signing_keys` stores only the public key + `secret_ref` (the key
    resource name) + `kid`. Tickets carry a compact **JWS** `{kid}` header / `{ticket_id, event_id,
    ticket_type_id, issued_at}` payload, verifiable offline by WebCrypto.
  - **Issuance (F11):** idempotent `issue-tickets` worker expands `order_items` by qty into one
    `tickets` row per unit (new `tickets.seq` + unique `(order_item, seq)` index makes retries no-ops),
    signs + stores the token. `markOrderPaid` now enqueues only `issue-tickets`; that worker chains
    `send-confirmation` in the same tx (so the email always contains the tickets — no sibling-job race).
  - **Notifications:** a `MailProvider` seam (**Resend** — only file importing `resend`, import-linted —
    vs a console fake), `send-confirmation` worker emails the receipt + per-ticket QR PNG attachments,
    idempotent on a new unique `notifications (order_id, kind)` index.
  - **Door scan (INV-8):** online redeem is an atomic check-and-set on `tickets.redeemed_at`; offline
    reconcile is first-scan-wins by gate time; every attempt (admit/reject) is logged to `ticket_scans`.
    Public **JWKS** + **revocation-list** endpoints feed offline scanners; `revokeTicket()` is exposed on
    the fulfillment provider for Phase 5 refunds/cancellations.
  - **Scanner auth (ADR-008):** an event-scoped **scan access token** (new `scan_tokens` table, SHA-256
    hashed; the `AuthGuard` resolves it into a narrow `ticket:scan`-only Principal — the second,
    non-cookie auth path) plus a data-only **`org.scanner`** role. Issuing/revoking tokens needs
    `org:manage_members`, so a scan token can't mint more tokens.
  - **Scanner PWA** (`apps/web/scan`): camera QR scan (`@zxing/browser`), offline Ed25519 verify
    (WebCrypto + `@noble/ed25519` fallback) against cached JWKS, IndexedDB redemption cache + offline
    queue + reconcile-on-reconnect, service worker + manifest. Organizers mint a scan link from the
    event dashboard. Migration `0005`. 15 new tests (issuance idempotency, double-scan, revoke, offline
    first-scan-wins, scan-token scope/expiry/revoke, email idempotency). *Live-verify on staging still
    needs the GCP KMS key + Resend domain.* Also fixed the `npm test` glob (was quoted-less `**`, which
    dash collapses — only the rate-limit test had been running in the main CI job).
- 2026-06-15 — Phase 3 — **rate limiting / bot defense** on the hot checkout endpoints
  (`shared/rate-limit.guard.ts`): a per-IP sliding-window `RateLimitGuard` on `POST /holds`
  (20/min) and `POST /orders` (10/min, tighter — each creates a Stripe PaymentIntent). Client IP is
  read from `X-Forwarded-For` (managed-split proxy chain, ADR-010). In-memory / per-instance — a
  deliberate seam: a Redis-backed store swaps in behind the same guard for global limits when a hot
  onsale needs it (ADR-003). 3 unit tests. **Phase 3 is now code-complete** and merged to `main`
  (PR #2); what remains is the **staging live-verify** of the exit criterion (organizer signup →
  publish → guest purchase in the browser). **Organizer team management is deferred to Phase 6**
  (the `organization_invitations` schema exists; the invite-staff flow pairs with admin-invite
  onboarding, ADR-012) — it is not a Phase 3 exit-criterion item.
- 2026-06-15 — Phase 3 (in progress) — **`apps/web` (Next.js buyer + organizer UI)** built over
  the finished Phase 3 APIs. **Buyer flow** (public, guest §4.2): SSR marketplace listing (`/`,
  resilient to API hiccups) + event page (`/e/:orgSlug/:eventSlug`) with live availability →
  `TicketPurchase` client drives holds → orders (server-priced, INV-5) → **Stripe PaymentElement**
  (PCI minimization — card data never hits our servers) with a clearly-marked dev fallback that
  posts the Fake provider's webhook → `/checkout/complete`. **Organizer dashboard** (Clerk-gated):
  org list/create, event authoring, ticket types, publish — authed via the Clerk session JWT as a
  Bearer token the API validates (HR-7) and resolves through OUR RBAC (INV-6). Wiring: same-origin
  `/api/*` rewrite proxies to the NestJS API (no CORS); `/me` extended with org names. **Clerk is
  fully optional** — a single server-side gate (both keys) mounts ClerkProvider/middleware only
  when configured, so a missing/partial Clerk config degrades to the public guest experience
  instead of crashing (verified). Import-lint **scoped to `apps/api`** so the browser
  `@clerk/nextjs` + `@stripe/*` packages (auth chrome / PaymentElement, ADR-008) don't trip
  HR-1/HR-7; 188 modules cruised clean. Verified live: web+API boot, all surfaces 200, the `/api`
  proxy reaches the API, RBAC still gates authoring. Remaining in Phase 3: rate limiting on
  `/holds`+`/orders`. (Full data happy-path e2e is gated on a running Postgres — covered by the 51
  API tests meanwhile.)
- 2026-06-12 — Phase 3 (in progress) — **checkout pricing: promo codes + sales tax**. The saga now
  computes the full money breakdown server-side (INV-5): **discount** (catalog `resolveDiscount` —
  validates active/window/event/applicability/caps, computes PERCENT/FIXED reduction; redemption
  recorded in-tx via `recordRedemption` with a **race-safe `times_redeemed` cap guard**, atomic with
  order creation), **platform fee on the post-discount base**, and **sales tax** (ADR-011) via a new
  `SettlementProvider.calculateTax` seam — Stripe Tax in the real provider (HR-1, called outside the
  tx HR-4), Fake provider with a configurable rate for tests. Tax is applied to the taxable,
  post-discount portion (`ticket_types.taxable`; discount allocated proportionally; no address ⇒ no
  nexus ⇒ no tax). Orders persist `discount/tax/discount_code_id`; `organizer_earnings` records
  post-discount gross/net + tax; `POST /orders` accepts `code` + billing `address`. The
  `orders_amount_breakdown` CHECK (amount = subtotal − discount + tax + fee) is now exercised across
  combinations by a **property test**. 9 new tests (51 total, 1 parallel skipped); typecheck,
  import-lint, build, boot green. Real Stripe Tax verified live later (like `createCharge`).
- 2026-06-12 — Phase 3 (in progress) — **`discovery` module** built (public, read-optimized).
  Unauthenticated buyer reads: `GET /events` (PUBLISHED only, paginated ≤100, soonest-first, with
  org + cheapest-active-tier "from" price) and `GET /e/:orgSlug/:eventSlug` (full event page with
  **live per-tier availability** and sold-out flags; DRAFT/unknown → 404, existence not leaked;
  HIDDEN tiers omitted). Owns no tables — composes the public read seams (HR-2): the extended
  `CatalogProvider` (`listPublishedEvents`/`getEventBySlug`/`getTicketTypesForEvents`), identity's
  `getPublicOrganization*`, and ordering's new `getAvailability` (availability without touching
  `ticket_inventory` directly). 5 new tests (42 total, 1 parallel skipped); typecheck, import-lint,
  build, and live boot (routes mapped, `GET /events` public) green.
- 2026-06-12 — Phase 3 (in progress) — **`catalog` module** built (branch `phase-3-catalog`).
  `CatalogService` (authoring: create/update/list events + ticket types, `publishEvent`) with
  every method **tenant-scoped** (INV-3, a `loadOwnedEvent` ownership check distinct from the RBAC
  guard) and **server-side money/capacity validation** (INV-5). Added `ticket_types.quantity_total`
  (authored capacity; migration `0004`, expand/contract-backfilled from live inventory); **publish
  seeds `ticket_inventory`** from it (INV-1) and is idempotent (`onConflictDoNothing`), with new
  tiers on a live event seeded immediately and capacity never lowerable below sold+held.
  `CatalogController` exposes org-scoped routes under `/orgs/:orgId/events` behind
  `EVENT_CREATE/EVENT_PUBLISH/EVENT_VIEW` (INV-6). Introduced the **`CatalogProvider` seam** and
  refactored `ordering` to read events/ticket-types through it instead of catalog's tables —
  closing the documented HR-2 shortcut (the org/connected-account read remains a noted identity-seam
  follow-up). 8 new tests (37 total, 1 parallel skipped); typecheck, import-lint, `nest build`, and a
  live boot (all routes mapped, RBAC returns 401 unauthenticated) green. Still in Phase 3: discovery
  (public event pages), `apps/web` (organizer + buyer UI), promo/comp codes, sales-tax display,
  rate limiting.
- 2026-06-11 — Data-model build-out ahead of Phase 3 (schema + migration `0003`, money-path code,
  tests — all green). A pre-Phase-3 review hardened the schema for the full business, not just the
  hot path. **Orders** gained a stored money breakdown (`subtotal/discount/tax/fee/amount`) with a
  CHECK enforcing `amount = subtotal − discount + tax + fee` (money-integrity), `discount_code_id`,
  and `utm_*`; **`order_events`** appends a lifecycle trail on every transition (created/paid/
  payment_failed — wired into `inventory.ts`). **Sales tax** (ADR-011) columns added
  (`orders/order_items/organizer_earnings.tax_cents`, `ticket_types.taxable`). **Marketing:**
  `discount_codes` (+ `discount_code_ticket_types`, `discount_redemptions`). **Attendee vs buyer:**
  `tickets.attendee_*` + append-only `ticket_scans` (every admit/reject, INV-8). **Money ops:**
  `payments` card metadata (brand/last4/country, non-PCI) + `provider_charge_id` +
  `processing_fee_cents`, `disputes`, `payouts`, `refunds.initiated_by_user_id`. **Trust/ops:**
  `audit_log` (INV-9), `notifications` delivery log, `organization_invitations`, and
  `users.phone/marketing_consent/deleted_at/anonymized_at` (DSAR). Migration backfills
  `orders.subtotal_cents = amount − fee` for pre-existing rows before the CHECK (expand/contract).
  29 tests (2 new); typecheck + import-lint green. Most tables are populated by their owning phase
  (3–6); they exist now so the model is stable and back-fill-free.
- 2026-06-11 — Roadmap re-sequence + scope decisions (planning — no code yet). Added **ADR-011**
  (sales tax: calculate + collect via **Stripe Tax** inside `settlement`; the Connect
  seller-of-record organizer remits; platform reports tax collected — HR-3 carved so only
  remittance/filing stays deferred). Added **ADR-012** (admin & support surfaces act on existing
  contexts via their providers, never new tables, with an **append-only audit log**; impersonation
  is gated/time-boxed/logged) and **INV-9** (privileged admin/support actions are audit-logged).
  §4 gains an operational-surfaces note; §8 reconciles the tax leak. Roadmap gains **Phase 6 —
  Admin, support & trust tooling** (platform-admin console, CS dashboard, audit log, buyer
  self-service/my-tickets, GDPR/CCPA DSAR) and renumbers Hardening to **Phase 7**; cross-cutting
  gaps (promo/comp codes, timezones, disputes/chargebacks, email deliverability, accessibility,
  organizer team mgmt) fold into Phases 3–5. Now **12 ADRs, 9 invariants, 8 hard rules**. See the
  plan file + CLAUDE.md.
- 2026-06-11 — Phase 2 hardening — implemented the §6 **RESERVED** hold state (it was specced
  but missing in code). Previously a hold backing a `PENDING_PAYMENT` order stayed `ACTIVE`
  with its original 10-min timer, so the sweeper could release it mid-payment; a later
  `payment_intent.succeeded` then ran `held -= qty` on released inventory, violating the
  no-oversell CHECK and wedging the webhook (buyer charged, order never finalized). Fix:
  `hold_status` gains `RESERVED`; `createOrderForHoldGroup` flips the group's holds
  `ACTIVE → RESERVED` and extends the timer to a 20-min payment window, so the §7.5 sweeper
  (ACTIVE-only) skips them (F2). A companion sweeper `releaseAbandonedReservations` reclaims
  `RESERVED` holds whose window lapsed without the order reaching `PAID` (abandoned/failed
  checkout), race-safe via a `RESERVED → EXPIRED` status guard + not-`PAID` EXISTS; wired as
  `sweep-reservations`. Defense-in-depth (F5): `markOrderPaid` now finalizes off each hold's
  status — still-reserved → `held → sold`; already-released → re-acquire from availability
  (oversell-proof), else throw `InventoryUnavailableError` to roll back (Stripe re-delivers →
  reconciliation/refund) rather than oversell. Migration `0002` (additive enum value). 5 new
  tests (26 total); typecheck + import-lint green.
- 2026-06-11 — Phase 2 (Checkout saga end-to-end) — core flow: `ordering` HTTP (`POST /holds`,
  `POST /orders`, both public for guest checkout §4.2) + a client `IdempotencyInterceptor`
  backed by `idempotency_keys` (§7.2#1, F7). New `settlement` module: `SettlementProvider`
  seam with `StripeConnectProvider` (destination charge + app fee; idempotency key = order id,
  F3; the **only** Stripe importer — HR-1) and a `FakeSettlementProvider` (selected when
  `STRIPE_SECRET_KEY` unset). Finalization is webhook-driven (HR-5): signature verified via the
  provider, deduped via a new `processed_webhook_events` table + status-guarded UPDATE
  (exactly-once, F5/F6); `markOrderPaid` now records the `payments` row (gap 4) and enqueues
  `issue-tickets` + `send-confirmation` **transactionally** via a new `outbox` table + worker
  relay (HR-6, gap 1); `PAYMENT_FAILED` keeps the hold for retry (F4). Platform fee is
  data-driven (INV-5), cascading event → org → platform default (7%), via `fee_bps`/
  `fee_flat_cents` on `events`/`organizations`. Stripe Connect account columns added to
  `organizations` (gap 3). Migration `0001` (additive/expand-safe). Real Stripe `createCharge`
  verified live in test mode; 21 tests (7 new), import-lint green. **Pending to close the
  phase:** live signed-webhook check on staging + true-parallel oversell test on server
  Postgres (gap 5, CI).
- 2026-06-11 — Phase 1 (Identity, tenancy & RBAC): `identity` module with an
  `IdentityProvider` seam (Clerk impl — HR-7, the only Clerk importer — + a Fake for
  tests), GUEST→REGISTERED find-or-create/merge by normalized email (INV-7), permission
  catalog + `can()` + global `AuthGuard`→`PermissionsGuard` enforcing permissions (INV-6)
  within route org scope (INV-3), org self-signup (`org.owner`), and idempotent role
  seeding (`platform.admin`, `org.owner`; platform admins via a synthetic-org membership).
  Sample protected endpoint (`/orgs/:orgId/dashboard`) verified rejecting anonymous/cross-
  tenant at runtime. 8 new tests (14 total); import-lint confirms the Clerk boundary.
- 2026-06-11 — Phase 0 (path-to-production) scaffolding: monorepo workspace; NestJS app
  (`apps/api/src/main.ts`, `app.module.ts`) with `/healthz` + `/readyz`; `worker.ts`
  (pg-boss) hosting the §7.5 sweeper; `shared/` primitives (Money/INV-5, errors, Queue
  interface); CI (`.github/workflows/ci.yml`) with dependency-cruiser **import-lint
  enforcing HR-1/HR-7**; production migration runner (`src/db/migrate.ts`, expand/contract);
  Docker + Render blueprint + `docs/deployment.md` (ADR-010). Standardized `apps/api` on
  **CommonJS** (NestJS DI relies on emitted decorator metadata, which the esbuild/tsx path
  drops); tests still run via tsx, app builds via `nest build`.
- 2026-06-10 — Implemented the Drizzle schema in `apps/api/src/db/schema/` (one file per
  bounded context): identity (users/orgs/roles/permissions/memberships), catalog
  (events/ticket_types), ordering (ticket_inventory/hold_groups/holds/orders/order_items/
  idempotency_keys), settlement (organizer_earnings/payments/refunds), fulfillment
  (signing_keys/tickets). No-oversell (INV-1) enforced via DB CHECK constraints. Migration
  generation pending (no Node toolchain in the authoring environment yet).
- 2026-06-10 — Added ADR-009 (offline-capable Ed25519 signed-token ticket validation with
  server redemption state + first-scan-wins offline reconciliation) and ADR-010 (managed-
  split hosting: Vercel + Fly/Render + managed Postgres/Redis, single region). Fixed hold
  timer default (10 min). Added INV-8 and HR-8. Converted §11 from OPEN to deferred
  implementation detail — all major architecture decisions now resolved.
- 2026-06-10 — Added ADR-008 (managed auth via Clerk behind an IdentityProvider seam;
  cookie sessions for web, API tokens for native; AuthN/AuthZ separation; Clerk Orgs
  unused) and §4.2 buyer identity & guest-checkout lifecycle (GUEST→REGISTERED, email
  anchor, claim/merge). Wired buyer resolution into the saga. Added INV-7 and HR-7.
  Removed authentication from OPEN.
- 2026-06-10 — Added ADR-007 (permission-based RBAC, org-scoped roles) and §4.1
  authorization model (actor scopes, data model, v1-vs-later role seeding). Added INV-6
  (check permissions, not role names). Split OPEN auth into decided authorization vs. open
  authentication mechanism.
- 2026-06-10 — Added ADR-005 (Drizzle ORM) and ADR-006 (pg-boss queue). Updated §2 stack,
  §5 layout (db/migrations, worker), §7.3 finalization (transactional enqueue) and §7.5
  sweeper. Added HR-6 (transactional enqueue of cross-context side effects). Removed ORM
  and queue from OPEN.
- 2026-06-10 — Added ADR-004 (end-to-end TypeScript), §2 tech stack, §5 repo layout, and
  §7 detailed Checkout Saga (idempotency, three-phase flow, 11 failure modes, sweeper).
  Added INV-5, HR-4, HR-5.
- 2026-06-10 — Initial document: ADR-001 (modular monolith), ADR-002 (Stripe Connect,
  MoR-ready), ADR-003 (Postgres locking, Redis later), bounded contexts, reservation
  lifecycle, settlement abstraction, invariants.
