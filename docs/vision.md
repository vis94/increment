# Increment — North Star (Endgame Vision)

> **What this is.** The long-range vision and the structural principles that keep the path
> to it open. This is **not** a near-term build plan — the near-term roadmap (Phases 0–7,
> see the plan file + `architecture.md`) ships the ticketing v1. This doc exists so every
> decision is made with the endgame in mind. **Build behind seams, one context at a time —
> do not build endgame features speculatively.**
>
> Status: Living document. Created 2026-06-18.

## 1. The vision

Increment's endgame is **a unified commerce OS for venues & hospitality** — one platform a
venue runs its entire business on, replacing five vendors with one:

- **Ticketing** (Tixr) — events, onsales, door.
- **Reservations** (SevenRooms / a richer OpenTable) — restaurant & nightclub bookings.
- **Table / bottle service with visual floorplans** (FourVenues) — pick a specific table on
  a map, location-based pricing (behind the DJ booth ≠ by the restrooms), deposits / minimum
  spend.
- **F&B point-of-sale** (Square / Toast / AtVenu) — on-premise food & drink sales, processed
  in-house, eventually including **hardware** (card readers/terminals).
- **CRM + marketing** (Lalo) — one customer record across every interaction; campaigns.
- **Unified reporting** — one portal, not five logins.

**Thesis:** today a venue (e.g. a hospitality group running both nightclubs and restaurants)
pays and logs into 5+ platforms to run one business. Housing it all under Increment is
extremely **sticky**, and lets Increment take a cut of **every** revenue stream — door,
tables, bar, reservations. That makes Increment a **payments / e-commerce engine for venues**,
not a ticketing app.

## 2. Why the current architecture reaches this — without a rewrite

The endgame is reached by **adding bounded contexts**, which is exactly what the modular
monolith was chosen for. The load-bearing assets already in place:

- **Modular monolith (ADR-001).** Each new product is a new NestJS module/context. Additive.
- **The `settlement` seam + per-order `organizer_earnings` (ADR-002, INV-4).** This is the
  universal **money-truth spine** — every revenue stream can write through one money model.
- **The reservation lifecycle is unit-agnostic.** `AVAILABLE → HELD → RESERVED → SOLD` works
  identically for GA counters, assigned seats, specific tables, and time-slots — only the
  inventory *representation* changes, not the saga.
- **Identity / tenancy + data-driven RBAC.** Venues are orgs; staff roles are data (INV-6).
- **`marketing` capture.** The seed of the CRM, and proof we already practice can't-backfill
  data discipline.

## 3. Capability map — each is an additive new context

| Endgame piece | Shape | Reuses |
|---|---|---|
| Ticketing | built | — |
| Reservations | new context; **time-slot / resource availability** primitive | saga, `settlement`, identity |
| Table service + floorplans | new context; **per-unit (table/seat) inventory** + spatial data + deposits/min-spend | saga, `settlement` |
| F&B POS + hardware | **card-present** payments (Stripe Terminal / Square) + product/menu catalog + offline + devices; likely a **future service extraction** | `settlement` money-tracking |
| CRM + marketing | unified **customer profile** + activity stream | `marketing`, identity |
| Unified reporting | falls out of the unified money + customer model | one Postgres |

## 4. North-star principles to hold *now* (cheap insurance — framing, not builds)

These cost ~nothing today and prevent expensive retrofits later. Promote to ADRs in
`architecture.md` when convenient.

- **NS-1 — Money is "transactions across revenue streams," not "ticket orders."** Keep
  `orders` / `organizer_earnings` general; evolve toward line-items typed by stream
  (`ticket | reservation_deposit | table_min | f&b_item`). `settlement` stays the one money
  seam. This is the spine of the e-commerce engine.
- **NS-2 — Inventory is a unit-agnostic strategy behind one seam** (extends ADR-003). Counter
  / per-unit (seat, table) / time-slot are *strategies*; the saga is shared. Do not leak
  "counter" assumptions into the `ordering` interface.
- **NS-3 — Customer-centric.** The buyer is a durable **customer** accumulating cross-stream
  history; keep capturing activity (can't backfill). The CRM endgame is fed by what we record
  now.
- **NS-4 — Tenancy generalizes to `group → organizer → venue`, but stays flat today.** The
  endgame: a hospitality group (e.g. Tao Group) owns multiple organizers/subsidiaries (Omnia,
  Hakkasan), each with its own venues and **staff scoped to specific subsidiaries**. **We are
  NOT building that now, and it is NOT a near-term phase.** Today's customers are a single
  organizer (one group, one organizer, possibly multiple venues — venues are event-level data,
  not a structural layer). The hierarchy is **deferred**; we only keep the path open, and the
  existing design already does so — no near-term work required:
  - `organization` is the unit of tenancy + scoping (INV-3); a nullable `group_id` parent (and
    a `venue` child) are clean **expand** migrations later.
  - memberships are a join (user↔org↔role), so multi-org and subsidiary-scoped staff are
    **additive**, not a retrofit.
  - RBAC is data-driven (INV-6), so a `GROUP` role scope + group-scoped permissions are added
    as data + a small `buildPrincipal` expansion.
  - **Guardrail (the only thing required today):** don't assume an org has no parent, and
    don't collapse the user↔org membership join.
- **NS-5 — Merchant-of-Record + a double-entry ledger become inevitable at endgame.**
  Processing F&B = being a payments company. The `SettlementProvider` seam (ADR-002) already
  anticipates MoR; build the real ledger **when MoR lands** — not now (HR-3 still holds).

## 5. Explicitly deferred (named; no action now)

Each is a multi-phase domain, all additive behind the current structure:
- Reservations availability engine; floorplan + per-unit inventory; card-present POS +
  hardware.
- The real weight is **business/ops, not code structure**: money-transmission licensing, PCI
  for card-present, KYC, hardware logistics, offline reliability, and the operational surface
  of running five products. This is *why* we expand behind clean seams, one context at a time.

## 6. Marketing / CRM plumbing — is a near-term phase needed?

**No separate immediate phase.** The can't-backfill foundation (funnel events, consent
history, checkout demographics) is **already live** (`marketing` module, Phase 5
data-collection). Remaining marketing/CRM work already has homes:
- Promo-code management API + UI and analytics dashboards → **W3b (Marketing portal)**.
- Consent-at-signup + profile preference center + person-demographics → **Phase 6**.

The one cheap-insurance addition: when the **Phase 6 account/customer surface** is built,
define a **stable, stream-agnostic customer activity event log** so future streams
(reservations, F&B) emit into one unified history from day one. No other streams exist yet,
so there is nothing being lost today — this rides Phase 6, not a new phase.

## 7. The near-term plan is unchanged

The endgame **validates** the architecture; it does not change the near-term sequence. Finish
the ticketing v1 (Phases 6–7) and the frontend/portal track (W1–W5) first. Revisit this doc
before opening any new revenue-stream context.
