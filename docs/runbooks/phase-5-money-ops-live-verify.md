# Runbook — Phase 5 "Money-Ops" Live Verify (STAGING)

**Audience:** product owner doing the clicking. You can navigate Render / Stripe / Vercel
dashboards; this gives you exact steps, exact values, what to expect, and how to confirm via
logs and SQL.

**Environment:** STAGING only — Render (`increment-api`, `increment-worker`, `increment-db`,
`increment-redis`), Vercel (web), **Stripe TEST mode**. No real money moves.

**Placeholders** (substitute your environment values):
- `<API_BASE_URL>` — the `increment-api` public URL (Render service page → top of page).
- `<WEB_URL>` — the Vercel web app URL.
- `<ORG_ID>` — your test organizer's organization UUID.
- `<EVENT_ID>` — a test event UUID.

> Convention: **Expect:** lines are the pass/fail signal for each step. If an Expect line
> doesn't happen, jump to the **Troubleshooting** table (§9).

---

## 1. Overview

Phase 5 adds the organizer **money-ops** surface on top of the Phase 2 checkout saga and Phase 4
fulfillment:

- **Connect onboarding + publish gate** — an organizer completes Stripe **Express** KYC; the org's
  `charges_enabled` flips true via an `account.updated` webhook. **An org cannot publish an event
  until `charges_enabled` is true** (API returns `403 org.charges_not_enabled`).
- **Organizer refunds** — full or partial, per order; reverses the platform fee + organizer
  transfer, transitions the order, writes the **audit log**, and revokes tickets on a full refund.
- **Event cancellation** — marks the event `CANCELLED` and bulk-refunds every paid buyer + revokes
  their tickets (via a background job).
- **Reporting** — per-event sales + orders list (incl. refunded amounts; sales-tax in the sales
  report, ADR-011).
- **Disputes + payouts ingestion** — `charge.dispute.*` and `payout.*` webhooks are mirrored into
  settlement tables (DB-only; disputes have no UI, payouts show in a panel).

### Architecture facts that matter for testing

1. **Finalization is webhook-driven.** Order/payment/Connect/refund state is driven by the **Stripe
   webhook** at `POST <API_BASE_URL>/webhooks/stripe` — never the browser's confirm return. If the
   webhook isn't configured or fails signature verification, nothing finalizes.
2. **Refunds, cancellation, and revocation run as background jobs in `increment-worker`** via a
   transactional outbox (the API commits an outbox row in the same DB tx as the state write; the
   worker's relay drains it into pg-boss ~once/second). **The worker MUST be running and healthy**,
   or:
   - refunds: the order flips to `REFUNDED`/`PARTIALLY_REFUNDED` and the refund money moves
     (that happens synchronously in the API), **but tickets are not revoked** until the worker runs
     the `revoke-tickets` job;
   - event cancellation: the event flips to `CANCELLED` synchronously, **but no buyer is refunded**
     until the worker runs the `cancel-event-refunds` job.
3. **Destination charges (ADR-002).** The buyer is charged on the platform; the platform keeps the
   application fee; the organizer's net is transferred to their connected account. Refunds use
   `reverse_transfer` + `refund_application_fee` so the fee and transfer are clawed back
   proportionally. This is why the organizer must be onboarded before selling.

---

## 2. Step 0 — Pre-flight

### (a) Confirm the deploy on Render

1. Render dashboard → **`increment-api`** → **Events** tab.
2. Confirm the latest deploy is commit **`b7221df` "Merge phase-5-money-ops"** and shows **"Deploy
   live"**.
   - If not: **Manual Deploy → "Deploy latest commit"** and wait for it to go live.
3. Open the deploy's log → confirm the **pre-deploy** step ran:
   - `render.yaml` sets `preDeployCommand: node dist/db/migrate.js`. In the log you should see the
     migrate runner apply migrations through **`0007`** (`0007_fat_triton.sql`). That migration adds:
     ```sql
     ALTER TABLE "organizations" ADD COLUMN "connect_details_submitted" boolean DEFAULT false NOT NULL;
     ```
   - **Expect:** migration 0007 applied (or "already applied" on a re-deploy). If the column is
     missing you'll get 500s later — see §9.
4. Render → **`increment-worker`** → **Events** tab → confirm it **also redeployed `b7221df`** and
   is live. The refund/cancel/revoke **jobs run here** — a stale or stopped worker silently breaks
   §5/§6.

### (b) Health-check the API

```bash
curl -i <API_BASE_URL>/readyz      # Expect: HTTP/1.1 200
curl -i <API_BASE_URL>/healthz     # Expect: HTTP/1.1 200
```

`/readyz` is also Render's `healthCheckPath`, so a live deploy already implies 200 — but confirm.

### (c) Keep logs open during the whole test

Open and keep visible, side by side, for the rest of this runbook:
- **`increment-api` → Logs** (webhook ingestion, Connect status, refund API).
- **`increment-worker` → Logs** (the background jobs: revoke, cancel-refunds, etc.).

---

## 3. Step 0.5 — Stripe Dashboard webhook config (critical prerequisite)

Phase 5 events arrive on the **same** webhook endpoint you set up in Phase 2 (`<API_BASE_URL>/webhooks/stripe`),
with the **same signing secret** (`STRIPE_WEBHOOK_SECRET` already in Render). You only need to
**add event types** — do **not** create a new endpoint or rotate the secret.

1. Stripe Dashboard (**TEST mode**) → **Developers → Webhooks** → click the existing endpoint
   pointing at `<API_BASE_URL>/webhooks/stripe`.
2. **Add events** (Select events / Update details) — add all of these:
   - `charge.refunded`
   - `charge.dispute.created`
   - `charge.dispute.updated`
   - `charge.dispute.closed`
   - `account.updated`
   - `payout.paid`
   - `payout.failed`
   - `payout.created`
3. **CRUCIAL — enable "Listen to events on Connected accounts."**
   - `account.updated` and all `payout.*` events fire on the **connected account**, not the
     platform account. If the endpoint only listens to platform events, these **never arrive**.
   - **Why it matters / how to tell it's missing:** the organizer will finish Express onboarding
     successfully, but `charges_enabled` **never flips** in our DB and the dashboard keeps saying
     "Set up payouts" / "Pending" — because the `account.updated` webhook we sync off of never
     reaches us. (Workaround/recovery: the **"Refresh status"** button — see §4 — force-syncs from
     Stripe, but the webhook is the real path.)
   - If your dashboard separates this into two endpoints (one platform, one Connect), make sure the
     Connect endpoint subscribes to `account.updated` + `payout.*` and points at the **same** URL.

> Our endpoint dispatches by normalized event type (verified in
> `apps/api/src/modules/ordering/ordering.controller.ts`):
> `account_updated → ConnectService`, `charge_refunded → OrderRefundService`,
> `dispute_updated` / `payout_updated → SettlementWebhookService`.

**Expect:** After saving, the endpoint's event list shows all the new types. A bad signature is a
`400` in Stripe's delivery view; a `200` means we accepted it.

---

## 4. Step 1 — Connect onboarding + publish gate

### Verify the gate is closed first

1. As the test organizer, sign in at `<WEB_URL>` → org dashboard for `<ORG_ID>`.
2. Create (or open) a **DRAFT** event with at least one active ticket type, a start time, and a
   timezone. **Try to Publish.**
   - **Expect:** Publish is blocked. The web app shows
     *"Finish payout setup before publishing — set up payouts on your Events dashboard."* The API
     returns `403` with body `org.charges_not_enabled`.

Confirm via API directly (optional):
```bash
curl -i -X POST <API_BASE_URL>/orgs/<ORG_ID>/events/<EVENT_ID>/publish \
  -H "Authorization: Bearer <YOUR_SESSION_JWT>"
# Expect: HTTP/1.1 403  {"message":"org.charges_not_enabled",...}
```

### Do the onboarding

1. Dashboard → **"Payments & payouts"** panel → status badge reads **"Not set up"** → click
   **"Set up payouts"**.
   - This hits `POST /orgs/<ORG_ID>/connect/onboarding-link` (perm `connect:manage`), creates a
     Stripe Express account on first click, and redirects you to Stripe's hosted KYC.
2. Complete the Stripe Express **TEST** onboarding with these test values:
   | Field | Value |
   |---|---|
   | SSN (full) | `000-00-0000` |
   | SSN last 4 (if only asked for 4) | `0000` |
   | Date of birth | `01/01/1901` |
   | Phone | `000-000-0000` |
   | Bank routing number | `110000000` |
   | Bank account number | `000123456789` |
   | Address | any valid-looking US test address |
   | Email | the organizer's email |
3. Finish → Stripe redirects you back to `<WEB_URL>/dashboard/<ORG_ID>?connect=return`.

### Verify it cleared

- **In `increment-api` Logs**, after Stripe delivers `account.updated`, look for the
  `[ConnectService]` line (from `connect.service.ts`):
  ```
  account acct_XXXX: charges=true payouts=true
  ```
- **In the dashboard panel:** badge flips to **"Enabled"** and the panel reads
  **"Payouts enabled — you can publish events and get paid."**

Confirm in the DB (Render → `increment-db` → connect via `psql` / external connection string):
```sql
SELECT id, stripe_account_id, charges_enabled, payouts_enabled, connect_details_submitted
FROM organizations
WHERE id = '<ORG_ID>';
-- Expect: stripe_account_id = 'acct_...', charges_enabled = true,
--         payouts_enabled = true, connect_details_submitted = true
```

**Fallback — "Refresh status" button.** If the badge is stuck on "Pending" (account submitted but
`charges_enabled` not yet true, e.g. webhook lag or the Connect-listening toggle was off), click
**"Refresh status"**. It calls `GET /orgs/<ORG_ID>/connect/status` (perm `connect:view`) which
`refreshStatus()` reads live from Stripe (`accounts.retrieve`) and writes the org row. Re-run the
SQL above to confirm.

### Verify the gate is now open

- Re-try **Publish** on the event.
  - **Expect:** Publish succeeds; web shows *"Event published — it is now live and on sale."*; event
    `status = PUBLISHED`.

---

## 5. Step 2 — Refund

### Make a purchase

1. From a buyer browser (incognito), open the public event page and do a **guest checkout** for 1–2
   tickets.
2. Pay with the success test card:
   - Card **`4242 4242 4242 4242`**, any **future** expiry, any **CVC**, any **ZIP**.
3. **Expect:** order finalizes (driven by the `payment_intent.succeeded` webhook), and per Phase 4
   the buyer receives the **confirmation email with QR ticket(s)**.

Note the order id (`<ORDER_ID>`) — visible in the organizer Sales view, or:
```sql
SELECT id, status, total_cents FROM orders
WHERE event_id = '<EVENT_ID>' ORDER BY created_at DESC LIMIT 5;
-- Expect the new order: status = PAID
```

### Issue a full refund

1. Organizer dashboard → the event → **"Sales & orders"** section (the `EventSales` panel).
2. Find the order → click **Refund** → confirm the dialog
   (*"Refund this order in full? This returns the buyer's money and revokes their tickets."*).
   - This hits `POST /orgs/<ORG_ID>/orders/<ORDER_ID>/refund` (perm `refund:issue`).

### Verify

- **`increment-api` Logs:** the refund API call succeeds (HTTP 200). Shortly after, Stripe delivers
  `charge.refunded` → our endpoint returns **200** (reconcile path; idempotent with the sync path).
- **`increment-worker` Logs:** the `revoke-tickets` job runs:
  ```
  Revoked N ticket(s) for order <ORDER_ID>
  ```
- **Web:** the order row shows the refunded amount; the **"Refunded"** stat in the report increases.

SQL checks:
```sql
-- Order transitioned
SELECT id, status FROM orders WHERE id = '<ORDER_ID>';
-- Expect: status = REFUNDED

-- Refund row recorded
SELECT r.id, r.amount_cents, r.status, r.reason, r.initiated_by_user_id
FROM refunds r
JOIN payments p ON p.id = r.payment_id
JOIN orders o ON o.id = p.order_id
WHERE o.id = '<ORDER_ID>';
-- Expect: a row, status SUCCEEDED (card refunds settle sync), reason 'organizer refund'

-- Audit log (INV-9)
SELECT action, actor_user_id, actor_type, target_type, target_id, organization_id
FROM audit_log
WHERE target_id = '<ORDER_ID>' AND action = 'refund.issue';
-- Expect: a row, target_type = 'order', organization_id = '<ORG_ID>', actor_user_id = the organizer

-- Tickets revoked (the tickets table has a direct order_id column)
SELECT id, status, revoked_at FROM tickets WHERE order_id = '<ORDER_ID>';
-- Expect: status = REVOKED, revoked_at NOT NULL
```

### Partial-refund variant (optional)

Buy another order, then refund a **partial** amount. Easiest via API:
```bash
curl -i -X POST <API_BASE_URL>/orgs/<ORG_ID>/orders/<ORDER_ID>/refund \
  -H "Authorization: Bearer <YOUR_SESSION_JWT>" \
  -H "Content-Type: application/json" \
  -d '{"amountCents": 500, "reason":"partial test"}'
```
- **Expect:** order `status = PARTIALLY_REFUNDED`; a `refunds` row + `audit_log` `refund.issue` row;
  **tickets stay valid** (no `revoke-tickets` job — only a *full* refund revokes). The order remains
  refundable (you can refund the rest later).

---

## 6. Step 3 — Event cancellation

1. Use a **different** published event. Buy 1–2 tickets on it (card `4242 4242 4242 4242`), so there
   are paid orders to refund. Confirm at least one order is `PAID`.
2. Organizer dashboard → that event → **EventEditor** → **"Cancel event"** button → confirm the
   dialog (*"Cancel this event? Every buyer is refunded in full and their tickets are revoked. This
   cannot be undone."*).
   - This hits `POST /orgs/<ORG_ID>/events/<EVENT_ID>/cancel` (perm `event:cancel`).

### Verify

- **Web:** *"Event cancelled — buyers are being refunded and tickets revoked."*
- **`increment-worker` Logs:** the `cancel-event-refunds` job runs, then per-order revokes:
  ```
  Refunded N order(s) for cancelled event <EVENT_ID>
  Revoked M ticket(s) for order <ORDER_ID>
  ```

SQL checks:
```sql
-- Event cancelled
SELECT id, status FROM events WHERE id = '<EVENT_ID>';
-- Expect: status = CANCELLED

-- Every paid order on the event is now refunded
SELECT id, status FROM orders WHERE event_id = '<EVENT_ID>';
-- Expect: all formerly-PAID orders now REFUNDED

-- Audit row for the cancel
SELECT action, target_type, target_id, organization_id
FROM audit_log
WHERE target_id = '<EVENT_ID>' AND action = 'event.cancel';
-- Expect: a row (target_type 'event'); plus one 'refund.issue' row per refunded order

-- Tickets revoked
SELECT status, count(*) FROM tickets WHERE event_id = '<EVENT_ID>' GROUP BY status;
-- Expect: REVOKED for the previously-issued tickets
```

> If the event flips to `CANCELLED` but no orders refund and the worker log is silent, the worker or
> the outbox relay isn't running — see §9.

---

## 7. Step 4 — Dispute

1. Buy a ticket on a published event using the **dispute** test card:
   - Card **`4000 0000 0000 0259`** (settles, then **auto-disputes** shortly after).
2. Wait for Stripe to fire `charge.dispute.created` (TEST mode triggers it automatically; usually a
   minute or two).

### Verify

- **`increment-api` Logs:** the webhook is dispatched to `SettlementWebhookService`; look for the
  `[SettlementWebhookService]` line:
  ```
  dispute dp_XXXX needs_response on payment <PAYMENT_ID>
  ```
  *(status text reflects the normalized enum — e.g. `needs_response` → stored as `NEEDS_RESPONSE`.)*
- There is **no UI** for disputes — confirm in the DB only:
```sql
SELECT d.id, d.provider_dispute_id, d.amount_cents, d.status, d.reason, d.evidence_due_by
FROM disputes d
JOIN payments p ON p.id = d.payment_id
JOIN orders o ON o.id = p.order_id
WHERE o.event_id = '<EVENT_ID>'
ORDER BY d.created_at DESC;
-- Expect: a row, provider_dispute_id 'dp_...', status NEEDS_RESPONSE (or UNDER_REVIEW),
--         evidence_due_by set
```
- **Expect:** the endpoint returned `200` (Stripe delivery view), and the row exists. (A dispute on a
  charge we don't have is silently ignored — fine here since the charge is ours.)

---

## 8. Step 5 — Payout

Test-mode payout events are awkward to produce from a browser (Stripe normally schedules payouts).
Use one of:

**Option A — Stripe CLI (simplest):**
```bash
stripe trigger payout.paid
```
This fabricates a `payout.paid` event. For it to land in our `payouts` table it must carry an
`event.account` matching the org's connected account, and the org must already exist with that
`stripe_account_id`. If the CLI event has no/unknown `account`, the handler **ignores** it (by design
— "a payout for an account we don't track").

**Option B — Manual test payout on the connected account:**
1. The connected account needs a **test balance** first — make at least one successful destination
   charge to the org (Step 2's purchase does this), so funds land on the connected account.
2. In the Stripe Dashboard, view the connected account → **Payouts → Create test payout** (or use the
   API with `Stripe-Account: acct_...`). Stripe then emits `payout.created` → `payout.paid` on that
   connected account, which (with the Connect-listening toggle from §3 on) reaches our endpoint.

### Verify

- **`increment-worker` / `increment-api` Logs:** `[SettlementWebhookService]`:
  ```
  payout po_XXXX paid for org <ORG_ID>
  ```
- **Web:** the **"Payments & payouts"** panel shows a **"Recent payouts"** list reflecting it
  (`GET /orgs/<ORG_ID>/payouts`, perm `payout:view`).
- DB:
```sql
SELECT id, provider_payout_id, amount_cents, status, arrival_date
FROM payouts WHERE organization_id = '<ORG_ID>' ORDER BY created_at DESC;
-- Expect: a row, provider_payout_id 'po_...', status PAID
```

> Note: payout ingestion is also covered by unit tests, so a green CI run already exercises the
> normalization + upsert path; this step just confirms the live wiring + Connect-listening toggle.

---

## 9. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Onboarding completes but `charges_enabled` never flips (badge stays "Pending"/"Not set up") | The webhook endpoint isn't listening to **events on Connected accounts**, so `account.updated` never arrives | In Stripe → the endpoint → enable **"Listen to events on Connected accounts"** and ensure `account.updated` is subscribed (§3). As a recovery, click **"Refresh status"** in the panel (force-syncs via `GET /connect/status`). Confirm with the `organizations` SQL in §4. |
| Stripe shows **400** on webhook deliveries | Signing-secret mismatch or wrong endpoint URL | Confirm Render `STRIPE_WEBHOOK_SECRET` matches the endpoint's signing secret, and the endpoint URL is exactly `<API_BASE_URL>/webhooks/stripe`. A bad signature is rejected as `400` before any handler runs. |
| Refund "works" in the API (order → REFUNDED, money moves) **but tickets aren't revoked** | `increment-worker` not running, or the outbox relay isn't draining | Check `increment-worker` is **live** (Render → Events) and its Logs show `Worker started` + periodic activity. The `revoke-tickets` job runs there; the order row flips synchronously in the API regardless. Restart the worker if needed. |
| Event flips to **CANCELLED** but no buyers are refunded | Same as above — `cancel-event-refunds` runs in the worker | Verify the worker is healthy; look for `Refunded N order(s) for cancelled event …`. The job is idempotent, so a worker restart re-runs it safely. |
| **403** on `/connect/*`, `/orders/:id/refund`, `/reports/*`, `/events/:id/cancel`, or `/payouts` | Caller lacks the required org permission, or wrong `<ORG_ID>` in the path | These need `connect:manage`/`connect:view`, `refund:issue`, `order:view`, `event:cancel`, `payout:view` respectively — all on **`org.owner`**. Sign in as the org owner and ensure the path `<ORG_ID>` matches the org you're a member of (INV-3/INV-6: the guard checks permissions against the path `:orgId`). |
| **500s** on connect/publish/onboarding right after deploy; error mentions `connect_details_submitted` | Migration **0007** not applied | Re-run the deploy so the `preDeployCommand` (`node dist/db/migrate.js`) applies `0007_fat_triton.sql`, or run `npm run migrate` against staging. Confirm: `SELECT connect_details_submitted FROM organizations LIMIT 1;` should not error. |
| Refund succeeds but no `refund.issue` audit row | Looking at the wrong target | Audit rows key on `target_id = <ORDER_ID>`, `action = 'refund.issue'`. Event cancel writes `action = 'event.cancel'` with `target_id = <EVENT_ID>`, plus one `refund.issue` per order. |

---

## 10. Appendix

### New / relevant endpoints

| Method | Path | Permission | Handler | Key tables |
|---|---|---|---|---|
| `POST` | `/orgs/:orgId/connect/onboarding-link` | `connect:manage` | `SettlementController.onboardingLink` → `ConnectService.startOnboarding` | `organizations` |
| `GET` | `/orgs/:orgId/connect/status` | `connect:view` | `SettlementController.status` → `ConnectService.refreshStatus` | `organizations` |
| `GET` | `/orgs/:orgId/payouts` | `payout:view` | `SettlementController.payouts` → `SettlementWebhookService.listPayouts` | `payouts` |
| `POST` | `/orgs/:orgId/orders/:orderId/refund` | `refund:issue` | `RefundController.refund` → `OrderRefundService.refundOrder` | `orders`, `refunds`, `payments`, `audit_log`, `tickets` |
| `GET` | `/orgs/:orgId/orders` | `order:view` | `ReportController.listOrders` | `orders` |
| `GET` | `/orgs/:orgId/reports/sales` | `order:view` | `ReportController.sales` | `orders`, `organizer_earnings` |
| `POST` | `/orgs/:orgId/events/:eventId/publish` | `event:publish` | `CatalogController.publish` (gated on `charges_enabled`) | `events`, `ticket_inventory`, `organizations` |
| `POST` | `/orgs/:orgId/events/:eventId/cancel` | `event:cancel` | `CatalogController.cancel` → `CatalogService.cancelEvent` | `events`, `audit_log`, `orders`, `refunds`, `tickets` |
| `POST` | `/webhooks/stripe` | (Stripe signature) | `OrderingController.stripeWebhook` (dispatches Connect/refund/dispute/payout/payment) | `processed_webhook_events`, `organizations`, `orders`, `refunds`, `disputes`, `payouts` |

All `org.owner` permissions are seeded in `apps/api/src/modules/identity/roles.ts` /
`permissions.ts`.

### Stripe test cards used

| Card | Purpose |
|---|---|
| `4242 4242 4242 4242` | Successful charge (any future exp / any CVC / any ZIP) — used in Steps 2, 3, 6, 8 |
| `4000 0000 0000 0259` | Settles then **auto-disputes** — used in Step 4 (dispute) |

Connect Express onboarding test inputs are in §4 (SSN `000-00-0000`, DOB `01/01/1901`, routing
`110000000`, account `000123456789`, phone `000-000-0000`).
