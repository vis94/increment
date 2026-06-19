# Frontend & UX Spec (Source of Truth for `apps/web`)

> Companion to `docs/architecture.md` (the backend/system source of truth). This is the
> **UX blueprint** for the web app: surfaces, screens, flows, navigation, and states — plus
> the frontend stack. It is spec-level (no visual/brand design yet — see §8 Open).
> The web app is built in **Phase 3**; this doc is what Phase 3 implements against.
>
> **Status:** Living document. Last updated 2026-06-11.

---

## 1. Audiences & surfaces

Five surfaces, mapping onto the bounded contexts (architecture §4):

| Surface | Audience | Backend contexts | Device priority |
|---|---|---|---|
| **Marketplace / discovery** | public buyers | discovery, catalog | mobile-first |
| **Checkout & buyer tickets** | buyers (guest or registered) | ordering, settlement, fulfillment | mobile-first |
| **Organizer dashboard** | org members (RBAC) | catalog, ordering, settlement, fulfillment, identity | desktop-first |
| **Door scanner** | scanner staff | fulfillment | mobile-only (PWA, offline) |
| **Platform admin** | platform staff | all (read/oversight) | desktop |

---

## 2. Frontend stack (decisions)

- **Next.js (App Router)** (ADR-004) — one app, route groups per surface (§3). Server
  Components fetch from the NestJS API; mutations via server actions / route handlers that
  call the API. Public pages are SSR/ISR for SEO.
- **Styling/components:** Tailwind CSS + **shadcn/ui** (Radix primitives) — accessible,
  owned-in-repo components, fast to build, themeable for brand later.
- **Auth UI:** Clerk React components (`<SignIn>`, `<UserButton>`, `<SignUp>`) for
  registered users; **custom guest email capture** in checkout (guests are not Clerk users —
  §4.2). The publishable key is `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`.
- **Payments UI:** Stripe `@stripe/react-stripe-js` **PaymentElement**, client-confirmed —
  card data never touches our servers (PCI minimization).
- **Shared types:** `packages/contracts` (DTOs + zod schemas) shared between API and web —
  one definition of an Event, Order, etc.
- **Forms/validation:** react-hook-form + **zod** (schemas reused from contracts).
- **Client data/caching:** TanStack Query for interactive/live dashboard data; RSC + tag
  revalidation elsewhere.
- **Charts:** a lightweight lib (e.g. Recharts) for the sales dashboard.
- **Scanner:** installable **PWA** — service worker + IndexedDB cache the event's public key
  and redemption log for offline operation (ADR-009).
- **Money:** always render server-provided, server-computed amounts (INV-5) — the client
  never computes totals/fees; it displays what the API returns, formatted.

**Responsive & a11y:** mobile-first for buyer surfaces, desktop-first for the dashboard,
mobile-only for the scanner. Baseline **WCAG 2.1 AA** (keyboard nav, focus states, labels,
contrast) — non-negotiable for a public commerce site.

---

## 3. App structure / route map (information architecture)

One Next.js app, path-based route groups for v1 (custom domains/subdomains per organizer are
a later concern):

```
(public)                      buyer marketplace — SSR/SEO
  /                           home / featured + search entry
  /events                     browse + search + filters
  /e/[orgSlug]/[eventSlug]    EVENT DETAIL (the conversion page)

(checkout)                    guarded by an active hold
  /checkout/[holdGroupId]     cart + timer → contact → payment → confirm
  /orders/[id]/confirmation   post-purchase (handles async webhook finalize)

(account)                     buyer
  /account/tickets            my tickets (QR)
  /account/orders             order history
  /t/[ticketToken]            single-ticket view (also reachable from emailed link, guests)

/dashboard                    organizer (auth + RBAC + org scope)
  /dashboard                  org home (KPIs)
  /dashboard/events           events list
  /dashboard/events/[id]      event editor (details, ticket types, pricing, publish)
  /dashboard/events/[id]/sales   sales dashboard
  /dashboard/orders           orders / attendees / refunds
  /dashboard/payouts          earnings + payouts (Connect)
  /dashboard/team             members + roles
  /dashboard/settings         org profile, Stripe Connect onboarding

/scan                         door scanner PWA (fulfillment)

/admin                        platform admin
```

Org context: the dashboard resolves the active org from the route/session; an **org switcher**
handles users who belong to multiple orgs (memberships are per-org — §4.1).

---

## 4. Design foundations (spec level)

- **Color roles** (themeable; brand TBD §8): `primary` (brand/action), `neutral` surfaces &
  text, semantic `success` / `warning` / `danger` / `info`. Trust-forward, high-contrast —
  this handles money.
- **Type scale:** display / h1–h4 / body / small / mono (for codes/IDs). One sans family.
- **Spacing:** 4px base scale. Generous touch targets (≥44px) on buyer/scanner surfaces.
- **Core components:** Button (primary/secondary/ghost/danger), Input/Select/Combobox,
  Dialog/Sheet, Toast, Table (sortable/paginated), Card, **StatusBadge** (order/event/ticket
  states), Tabs, **Stepper** (checkout), CountdownTimer, EmptyState, Skeleton, Money display.
- **State conventions — every data view defines all four:**
  - **Loading** → skeletons (never layout-shifting spinners on content).
  - **Empty** → explanation + primary CTA (e.g. "No events yet → Create event").
  - **Error** → inline message + retry; preserve user input.
  - **Success** → toast for actions; inline confirmation for flows.
- **Permission-gated UI (INV-6):** the dashboard **hides/disables** actions a member lacks
  permission for (e.g. no `payout:view` → no Payouts nav). This is affordance only — the
  **server still enforces**; the UI never becomes the security boundary.

---

## 5. Surface specs

### 5A. Marketplace & discovery
**Purpose:** buyers find an event and land on a page that converts. SEO-critical (SSR/ISR).

- **Home `/`** — search bar, featured/nearby/upcoming events, categories. Mostly a launchpad.
- **Browse `/events`** — results grid + filters (date, location, category, price, free/paid),
  pagination/infinite scroll. URL-encoded filters (shareable, SSR).
- **Event detail `/e/[orgSlug]/[eventSlug]`** — the conversion page:
  - Hero (title, date/time + timezone, venue, organizer), description, images.
  - **Ticket-type picker:** each tier (GA/VIP/…) with name, price (server-provided),
    quantity stepper bounded by `maxPerOrder` and availability. Live "X left" / "Sold out"
    per tier. Running subtotal (display only — server computes the real total).
  - Primary CTA **"Get tickets"** → creates a hold (POST /holds) → routes to checkout.
  - **States:** event DRAFT/unpublished → 404/hidden; SOLD_OUT → CTA disabled + waitlist
    placeholder (future); CANCELLED → banner.
- **SEO:** structured data (Event schema.org), per-event metadata, sitemap.

### 5B. Checkout & buyer tickets
**Purpose:** convert a hold into a paid order, then deliver tickets. Mirrors the §7 saga; the
UX must respect its async, webhook-driven finalization (HR-5).

- **Checkout `/checkout/[holdGroupId]`** — a stepper over the existing hold:
  1. **Cart + timer** — line items, totals incl. fees (from API), and a visible
     **10-minute countdown** (the hold's `expiresAt`). On expiry → release + "your hold
     expired, start over" (re-check availability; may be sold out — handle 409).
  2. **Contact** — email (guest path: no account required — §4.2) or signed-in user;
     optional "create an account to manage tickets" (Clerk) — never blocks purchase.
  3. **Payment** — Stripe **PaymentElement**; client-confirms the PaymentIntent.
- **Confirmation `/orders/[id]/confirmation`** — **critical async UX:** the client confirm
  returning is **not** proof of success (finalization is the Stripe webhook → `markOrderPaid`).
  Show **"Payment processing…"** and poll order status until `PAID` (then "Confirmed! tickets
  sent to <email>") or surface `PAYMENT_FAILED` with retry. Never show tickets before `PAID`.
- **Failure/edge states:** card declined (retry within the hold window), hold expired mid-flow,
  inventory lost to a race (graceful "no longer available"), double-submit (idempotency-keyed —
  shows the same order, never a second charge).
- **My tickets `/account/tickets`** — list of upcoming/past tickets, each opening the QR
  (`/t/[ticketToken]`). **Guests** reach the same view via a signed link in the confirmation
  email (no login). A "claim your account" prompt links guest tickets to a Clerk login (INV-7).

### 5C. Organizer dashboard
**Purpose:** organizers create/sell events, see money, and run the door. All routes auth +
RBAC + org-scoped; nav reflects the member's permissions.

- **Onboarding** — after org signup (`org.owner`), a checklist: complete profile → **Stripe
  Connect onboarding** (redirect to Stripe; we store account state) → create first event.
  Selling is gated on `charges_enabled` (Phase 5) — show a clear "finish payout setup to sell"
  banner until then.
- **Org home `/dashboard`** — KPIs (gross sales, tickets sold, upcoming events), recent
  activity. Empty state guides to "create event."
- **Events list `/dashboard/events`** — table with status (DRAFT/PUBLISHED/…), dates, sold/
  capacity, quick actions (edit, view sales, publish/unpublish).
- **Event editor `/dashboard/events/[id]`** — tabbed:
  - *Details* (title, description, date/time + timezone, venue, images, slug).
  - *Ticket types* — add/edit GA/VIP/… (name, price, capacity, `maxPerOrder`, sort, visibility).
  - *Pricing/fees* — view the resolved platform fee (event → org → default cascade);
    organizers see what they net (display only; server is source of truth — INV-5).
  - *Publish* — validation gate (must have ≥1 ticket type, capacity, payout setup) → PUBLISHED
    seeds inventory.
- **Sales dashboard `/dashboard/events/[id]/sales`** — revenue + tickets-sold over time
  (charts), by ticket type; live-ish during onsale (poll/revalidate). Requires `order:view`.
- **Orders / attendees `/dashboard/orders`** — searchable table; order detail (line items,
  buyer email, status); **refund** action (`order:refund`) → confirm modal (full/partial),
  reflecting that refunds flow through settlement (F10). Attendee/check-in export.
- **Payouts `/dashboard/payouts`** — earnings (`organizer_earnings`), payout schedule/history
  (Connect). Requires `payout:view`. Read-only in v1 (Stripe-scheduled).
- **Team `/dashboard/team`** — members + roles (org.owner/manager/staff/scanner). Invite/
  remove, change role. Requires `org:manage_members`. Adding tiers is data (INV-6).
- **Settings `/dashboard/settings`** — org profile, Connect status, branding (later).

### 5D. Door scanner (PWA) + Platform admin

**Door scanner `/scan`** — fast, offline-tolerant gate validation (ADR-009, INV-8):
- **Install/setup** — sign in (scanner role), pick the event → device caches that event's
  **public key** + current **revocation list** + a local redemption log (IndexedDB).
- **Scan loop** — camera scans QR → verify signature **offline** with the public key, then:
  - **online:** server check-and-set on `redeemed_at` → **green ✓ admit** / **red ✗ already
    scanned** (with when/where) / **revoked** (refunded/cancelled) / **invalid** (bad sig).
  - **offline:** validate signature + local log; admit (first-scan-wins) and queue the
    redemption; **sync** when back online (flag conflicts for staff).
- **UX priorities:** huge, unambiguous result states; sub-second feedback; sound/haptics;
  a manual "search by name/order" fallback; a live "scanned / capacity" counter.

**Platform admin `/admin`** — internal oversight (platform.admin): list/search orgs &
events, view an org's status (Connect, sales), support actions, platform-wide reporting,
reconciliation alerts (Phase 5). Read-heavy; mutations are deliberate and audited.

---

## 6. Cross-cutting flows & UX rules

- **Auth:** registered sign-in/up via Clerk components; guest checkout never forces an
  account; "claim account" links a guest's history on first login (INV-7). Dashboard/scanner/
  admin require auth; marketplace is public.
- **The hold timer is a first-class UX element** — always visible in checkout, with a
  released-on-expiry path. It's also the seam where a **waiting room** (festival-scale,
  future) would inject before checkout (ADR-003) — design checkout entry so a queue can
  precede it.
- **Async money truth:** UIs reflect server/webhook state, not optimistic client guesses, for
  anything involving payment or inventory (HR-5). "Processing" is a real, designed state.
- **Sold-out / contention:** every buy action handles a `409` (no longer available) gracefully
  — this is normal under load, not an error to scare the user with.
- **Email touchpoints** (notifications context): order confirmation (with ticket link),
  guest-claim prompt, refund/cancellation notices. The web confirmation page and the email
  are parallel delivery paths.

---

## 7. Frontend phasing (W1–W5)

A **functional** buyer + organizer UI already exists (`apps/web`, built over the Phase 3
APIs). It works but has not had a dedicated design/UX pass, and the public front-of-house
(landing page, search-at-scale) and clean surface separation are not yet done. These phases
**elevate the functional app to a designed product**, one **surface** at a time.

**Phase by surface, not by component.** Each surface is an independently shippable journey
with its own audience/device and backend bindings, and maps to a route group in §3.
Splitting per component causes churn and never shows a full journey. The **design system is
the cross-cutting foundation laid in W1** so surfaces don't get restyled repeatedly.

| Phase | Scope | Backend ready? |
|---|---|---|
| **W1 — Design system + public front-of-house** *(start here)* | Visual/brand identity (the §8-deferred look), themed component system (Tailwind/shadcn tokens), the **landing/front page** (hero, featured/curated events, value props, organizer CTA), **discovery at scale** (search; filters by date/location/category/price; pagination/infinite scroll; zero-result + loading states; SEO), and the **public ↔ dashboard separation** (§7.1). | ✅ catalog, discovery |
| **W2 — Buyer purchase experience** | Event detail conversion page, checkout (hold timer, guest, PaymentElement), async confirmation (poll → PAID), my-tickets/QR. | ✅ ordering, settlement (QR in Phase 4) |
| **W3 — Organizer dashboard** | Onboarding (Connect), event editor, sales dashboard, orders/refunds, payouts, team — on its own surface. | ✅ mostly |
| **W4 — Door scanner (PWA)** | Scan/redeem, offline. | ⛔ rides backend Phase 4 (signing keys) |
| **W5 — Platform admin** | Oversight/support. | ⛔ rides backend Phase 6 |

W1–W3 can proceed now (their APIs exist); W4/W5 follow their backend phases.

### 7.1 Surface separation (decision)
The public marketplace and the organizer dashboard are **distinct surfaces**, not one app
with a shared landing page:
- Separate route trees — ideally separate subdomains (public root vs. `app.`/`dashboard.`);
  separate navigation and entry points.
- The public landing shows **no dashboard chrome** — only a subtle "Create events /
  Organizer sign-in" link.
- **Rationale:** clearer UX per audience, clean public SEO vs. authed app, and a smaller
  public attack surface. The dashboard is fully auth-gated (Phase 1 RBAC).

### 7.2 Build notes
- Generate `packages/contracts` (zod + types) so both API and web share one definition.
- Keep all amounts/fees server-sourced; keep auth/permission checks server-enforced (the UI
  only hides what the server will also refuse — INV-5/INV-6).

---

## 8. Open / deferred (do not invent)

- **Visual & brand design** — color/type/logo/voice, the actual look. This doc is UX/IA only;
  the visual design pass happens in **W1** (§7), optionally via a Claude Design system synced
  with `/design-sync`.
- **Internationalization / multi-currency display**, **native mobile apps**, **reserved
  seating / seat maps** (not in scope — GA only), **waiting-room UI** (festival-scale, future),
  **resale/transfer UI** (future).
- **Real-time** sales/onsale updates beyond polling (SSE/websockets) — revisit if needed.

---

## 9. Change Log

- 2026-06-15 — Added §7 frontend phasing (W1–W5, split by surface with the design system as
  the W1 foundation) and §7.1 the public↔dashboard surface-separation decision. Reframed
  visual/brand design as W1 work (was open/deferred). Notes that a functional `apps/web`
  already exists; these phases elevate it to a designed product.
- 2026-06-11 — Initial frontend/UX spec: stack decisions (Next.js App Router + Tailwind/
  shadcn + Clerk + Stripe PaymentElement + contracts/zod), route map/IA, design foundations,
  and surface specs for marketplace, checkout/tickets, organizer dashboard, and scanner/admin.
  Captures domain-driven UX rules (hold timer, webhook-driven confirmation, permission-gated
  UI, offline scanning).
