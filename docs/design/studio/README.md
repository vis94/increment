# Organizer "Studio" dashboard — plan & source of truth

> **Resume anchor for Phase 8 (organizer dashboard).** ✅ **v1 BUILT** (branch `design-refresh`,
> uncommitted, awaiting review) — the dark Studio shell + all 9 sections + 5 backend adds. Verified
> by API tests (142) + import-lint + web typecheck + `next build`; NOT yet browser-clicked (needs a
> live API + signed-in org). The IA / backend inventory / mockups below are the design source. Last
> updated 2026-06-19.

## v1 build — what shipped (this pass)
Dark Studio at `apps/web/src/app/(studio)/dashboard/` (replaces the deleted legacy light dashboard;
`/dashboard` now served by the (studio) group). Shell = persistent `StudioSidebar` (org switcher +
nav, in `[orgId]/layout.tsx`) + per-page `Topbar`. Sections: **Overview** (KPIs + Connect banner +
recent orders), **Events** (Live/Draft/Past tabs + sold/capacity + create modal), **Event detail**
(sub-tabs Sales/Details/Tickets/Entry — inventory ledger, order drawer w/ partial refund, editor,
scan-link), **Orders & support** (filterable list + order drawer), **Reporting** (full breakdown +
sales-tax + CSV export), **Payouts** (Connect + history), **Team** (members + invites), **Settings**
(org identity read-only + deep links), and disabled **Promos**/**Analytics** v2 slots. Components in
`(studio)/dashboard/_components/`.
- **Backend adds (this pass):** `catalog.listEventSummaries` + inventory on `getEventDetail`
  (`GET /orgs/:id/events/summary`); `reporting.getOrderDetail` (`GET /orgs/:id/orders/:orderId`);
  `org.service.listOrgMembers` (`GET /orgs/:id/members`). Tests in
  `apps/api/src/modules/catalog/studio-additions.test.ts`. HR-2 respected (order-detail line items
  carry qty/price only — ticket-type names live in catalog; name enrichment is a later seam call).
- **Deferred (clearly marked in-UI):** organizer resend-confirmation, editable org settings/branding
  (no GET/PATCH endpoint yet), promo CRUD, demographic/funnel dashboards.

## Post-v1 follow-ups (merged to main + deployed to staging)
- **Sign-in/out UX fix:** explicit labeled `StudioAccountMenu` (Manage account · Back to attendee
  site · Sign out) in the sidebar footer + the org-bootstrap page (previously only a bare Clerk
  avatar; bootstrap page had no sign-out at all). Sign-out → `/`.
- **Tier-1 "Pulse" reporting (Recharts):** real daily-revenue chart + period-over-period KPI deltas
  on Overview; revenue chart (7/30/90 range) + per-event sales-by-ticket-type bars + sell-through on
  Reporting; revenue + sell-through-pace charts on the event Sales tab. Backend (ordering-owned):
  `GET /orgs/:id/reports/timeseries` + `/reports/ticket-type-sales` (web joins ticket-type names from
  event detail — HR-2 clean). Charts in `_components/charts.tsx`. No migration.
- **Reporting roadmap agreed with user (2026-06-19):** Tier 1 Pulse (DONE) → **Tier 2 "Funnel &
  channels"** NEXT (conversion funnel views→checkout→purchase, sales-by-source, abandoned checkouts,
  new-vs-returning — all from `marketing.funnel_events` already accruing, needs aggregation endpoints)
  → Tier 3 "Audience & door" (check-in analytics from scan data, customer/fan lifetime view,
  geo/demographic maps — last needs more capture). Charting lib = **Recharts**.

## Direction
**Dark Studio**, distinct from the light attendee site, same **lime** brand accent — so the two
audiences feel different (decided 2026-06-19, modeled off Tixr's attendee-site vs. Studio split).
Fonts: **Hanken Grotesk** + **JetBrains Mono**. Theme tokens already live in `globals.css` under
`.theme-studio` (dark blue-grey `oklch(0.12 0.008 260)` base, lime `oklch(0.84 0.19 130)` accent).
Reference design: `docs/design/organizer-sign-in.dc.html` (the sign-in, already implemented).

## What's already shipped (on `main`)
- `.theme-studio` dark tokens; the `(studio)` route group + dark layout.
- **Organizer sign-in/up** at `/organizer/sign-in` + `/organizer/sign-up` — split-screen brand
  panel (custom) + Clerk `<SignIn>`/`<SignUp>` themed dark (`@clerk/themes`). Files:
  `apps/web/src/app/(studio)/`.
- **Flow fix**: middleware sends unauthenticated `/dashboard` → `/organizer/sign-in` (not Clerk's
  hosted page); after sign-in → `/dashboard`. "Sell Tickets" on the attendee site lands here.
- **Still legacy/light**: the dashboard itself (`apps/web/src/app/(legacy)/dashboard/*` — OrgList,
  event editor, payments panel, team panel). These get rebuilt dark in the Studio, page by page.

## Information architecture (proposed — 7 sections)
Org-scoped shell: left sidebar + **org switcher** (a user can belong to multiple orgs), dark.

| # | Section | Purpose | Backend today |
|---|---|---|---|
| 1 | **Overview** | KPIs (gross, tickets, net, refunds), recent orders, "finish payout setup" banner | ✅ sales report + orders + Connect status |
| 2 | **Events** | **Live / Draft / Past** tabs (the priority) | ✅ events list+status; ◑ per-tier sold/capacity not exposed |
| 3 | **Orders & support** | Order lookup, refunds (full/partial), resend tickets | ✅ orders + refund; ◑ resend; ⛔ buyer⇄organizer ticket inbox |
| 4 | **Reporting** | Sales + **sales-tax-collected** (ADR-011), per-event; charts | ✅ aggregate report; ⛔ time-series/funnel/demographics |
| 5 | **Payouts** | Stripe Connect status/onboarding + payout history | ✅ exists |
| 6 | **Team** | Members + roles, invite/revoke | ◑ invites exist; ⛔ no "list accepted members" endpoint |
| 7 | **Settings** | Org profile, Connect, branding | ⛔ no org-settings GET/PATCH endpoint yet |

### Events tabs (priority) — derive from `status` + dates, no schema change
- **Live** = `PUBLISHED` and not ended (on sale / upcoming / ongoing)
- **Draft** = `DRAFT` (unpublished work in progress)
- **Past** = ended (`now > endsAt`) / `COMPLETED` / `CANCELLED`

Row: poster · title · date · venue · status · **sold/capacity** · gross · actions (sales, edit, ⋯).

## Backend capability inventory (organizer-facing — grounds the build)
Event status enum: `DRAFT | PUBLISHED | CANCELLED | COMPLETED`. Order status: `PENDING_PAYMENT |
PAID | PAYMENT_FAILED | REFUNDED | PARTIALLY_REFUNDED | CANCELLED`. Org roles: `org.owner |
org.manager | org.staff | org.scanner`.

**✅ Build NOW (endpoints exist):**
- Events: `GET/POST /orgs/:id/events`, `GET/PATCH .../events/:eventId`, `POST .../publish`,
  `POST .../cancel`, `POST/PATCH .../ticket-types`, venues CRUD `/orgs/:id/venues`,
  `POST /orgs/:id/uploads/event-image`.
- Orders/refunds: `GET /orgs/:id/orders?eventId=` (rows: id, eventId, status, amountCents,
  refundedCents, refundable, buyerEmail, createdAt), `POST /orgs/:id/orders/:orderId/refund`.
- Reporting: `GET /orgs/:id/reports/sales?eventId=` → { ordersCount, grossSalesCents,
  discountsCents, taxCollectedCents, platformFeesCents, totalChargedCents, refundedCents,
  netCollectedCents }.
- Payouts/Connect: `POST /orgs/:id/connect/onboarding-link`, `GET /orgs/:id/connect/status`,
  `GET /orgs/:id/payouts`.
- Team: `GET /me` (user + orgs), `POST /orgs`, invitations `POST/GET /orgs/:id/invitations`,
  `DELETE .../invitations/:invitationId`, `POST /invitations/accept`.
- Scanning: `POST/DELETE /orgs/:id/events/:eventId/scan-tokens`, `POST .../scan`,
  `POST .../scan/reconcile`, `GET .../revocations`.

**◑ Small backend ADDS (surface data that already exists):**
- Per-tier **inventory counts** (sold/available/held) for the events table + editor (live only at
  checkout today; needs a read endpoint).
- Per-**order detail** with money breakdown (subtotal/discount/tax/fee) — only aggregate report now.
- **List accepted members** + roles (today only PENDING invitations are listed).
- Organizer **resend confirmation** (resend exists only in the platform support module).
- **Org settings** GET/PATCH (profile, timezone, currency, branding, fee config).
- **Promo-code CRUD** `/orgs/:id/discounts` (codes are seeded/consumed, no management surface).
- **Attendee list** per event + per-attendee check-in/scan status (data logged, not exposed).
- **Earnings/balance** (`organizer_earnings`, pending payout) visibility.

**⛔ NET-NEW features (their own scoping):**
- **Buyer⇄organizer support ticketing/inbox** — no schema/endpoints exist. Today CS = the *actions*
  (refund / resend / lookup). A real inbox = tickets schema + a "contact organizer" link on the
  buyer's order + reply notifications. Mocked as the labeled "Customer requests — net-new" panel.
- **Analytics dashboards** — time-series revenue, funnel (data collected in `marketing.funnel_events`),
  demographics, promo-code performance. Data is captured; aggregation endpoints don't exist.

> `modules/support` is **platform staff only** (support.agent / platform.admin), NOT organizer-facing.

## Recommended build order
1. **Studio shell** — dark sidebar + org switcher + nav (the frame). Likely a `(studio)/dashboard`
   layout replacing the legacy chrome; move/rebuild the dashboard routes into the dark Studio.
2. **Events + Live/Draft/Past tabs** (priority) — wire to events list; add the inventory endpoint so
   sold/capacity is real.
3. **Overview** — KPIs from the sales report + Connect banner + recent orders.
4. **Orders & support** — list + refund + resend (add organizer resend).
5. **Reporting → Payouts → Team → Settings** — each its own pass (+ the small adds above).
6. **Net-new**: ticketing inbox + analytics, scoped as separate features.

## Mockups (dark, full-fidelity — open in a browser)
In `docs/design/studio/`: `studio-events.html` (priority — shell + tabs), `studio-overview.html`
(KPIs/home), `studio-orders.html` (orders + the net-new "Customer requests" panel).
**TODO mockups:** team, reporting, settings, the event editor.

## Planned feature — Spotify artist lineup (music events) [agreed 2026-06-19]
The deferred **lineup/performers** Tier-2 feature, populated via Spotify (better for the music
marketplace). **Yes it's feasible** — Spotify Web API gives artist name, images, genres, follower
count, and a link; auth is server-side client-credentials (a free Spotify dev app → client id/secret).
- **Schema:** new additive `event_performers` child table (`name, imageUrl, spotifyArtistId, genres,
  spotifyUrl, sortOrder, headliner`). Manual entry works too (comedy/sports/speakers reuse it).
- **Seam:** an `ArtistProvider` (Spotify adapter, server-side — keeps the secret off the client),
  same pattern as Settlement/Storage/Mail. `GET /orgs/:id/artists/search?q=`; **falls back to
  manual-only** when Spotify isn't configured.
- **Organizer (Studio event editor):** a "Lineup" section — search Spotify, pick artists (auto-fills
  photo/genres/link), reorder, mark headliners.
- **Buyer (event page):** a "Lineup" block of artist cards (photo · genres · "View on Spotify"),
  slots next to About/Location.
- **Needs:** a Spotify developer app (user's creds, env-gated like our other seams) + Spotify
  attribution/link-back per their Developer Policy (display their hotlinked image URLs, don't re-host).

## Reference material (LEARN FROM, then architect ours)
The user captured many screenshots of the **Tixr organizer dashboard** to study its functionality
and architect ours. Reference images live in `Tixr_images/` (e.g. `studio.jpg`, `creator page.jpg`,
`group management.jpg`, `past events.jpg`, `settings.pdf`). **Put new organizer-dashboard
screenshots in `docs/design/studio/reference/`** and review them before/while building — the goal
is to learn from Tixr's IA and build our own, not copy it.

## Open questions (for the user, before building)
1. Does the 7-section IA look right — anything to add/remove/rename?
2. Build order — start with the **shell + Events tabs**?
3. Mock the remaining screens (team/reporting/settings/editor) first, or start building after the
   three existing mockups are reviewed?
