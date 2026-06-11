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
receive public keys only. Keys are per-environment and rotatable via `kid`.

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
ticket_type      ( id, event_id, name, price_cents, currency, ... )
ticket_inventory ( ticket_type_id PK→ticket_type, total INT, sold INT, held INT )
   -- available is DERIVED: total - sold - held   (never stored)
   -- ONE row per ticket type = the row that gets hot for a hot event
hold        ( id, hold_group_id, ticket_type_id, qty, status, expires_at, ... )
order       ( id, hold_group_id, buyer_id, status, amount_cents, fee_cents,
              currency, payment_intent_id, idempotency_key, ... )
organizer_earnings ( order_id, organizer_id, gross_cents, fee_cents, net_cents )
```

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
adoption):** fund custody + double-entry ledger, chargeback liability, tax (1099-K, sales
tax), refund timing, money-transmitter licensing.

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
- **HR-1** — **The Stripe SDK may be called ONLY inside the `settlement` module.** No
  exceptions.
- **HR-2** — No module reads/writes another module's tables directly. Use its public
  interface or domain events.
- **HR-3** — Do not build MoR machinery (ledger, payout engine, tax, custom KYC) until
  explicitly decided. Build only the interface + Connect adapter + earnings record.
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

---

## 12. Change Log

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
