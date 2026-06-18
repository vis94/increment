import {
  pgTable,
  pgEnum,
  uuid,
  text,
  timestamp,
  jsonb,
  index,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { timestamps } from './_helpers';
import { users, organizations } from './identity';
import { events } from './catalog';
import { orders, holdGroups } from './ordering';

// ─── Marketing / Analytics foundations (ACTIVE — Phase 5, 2026-06-17) ──────────────────
//
// WHY THIS EXISTS NOW: the reporting & CRM features the business wants (demographics
// reports, drop-off/funnel metrics, Laylo-style email/SMS marketing) are all "later" as
// dashboards — but the underlying DATA CANNOT BE BACKFILLED. We must start capturing it from day
// one (the passive funnel for everyone; consent/demographics via the account) or the first 6
// months of events are blank forever. See the partner backlog + CLAUDE.md Phase 5 exit criterion.
//
// STATUS: ACTIVE. Exported from ./index.ts (migration 0006). Owned by the new `marketing`
// bounded context (modules/marketing) — the deferred placement call is resolved: all three
// concerns live in ONE module exposing a MarketingProvider write seam, rather than split
// (consent→identity, funnel→discovery). Ordering records the FUNNEL through that seam (HR-2),
// best-effort so capture can never fail a sale. Consent + demographics are NOT collected at the
// (often guest) checkout — they ride the account signup/profile + a post-purchase nudge, so the
// checkout stays clean; the seam methods are the primitives those flows call. The public POST
// /funnel ingest accepts only top-of-funnel CLIENT steps; server steps are written server-side so
// conversions can't be spoofed. See architecture.md §12 (2026-06-17).
//
// Enums are defined locally here (not in enums.ts) — they belong to this context alone.

// ── 1. Marketing consent (compliance-critical: TCPA / CAN-SPAM / GDPR / CCPA) ──────────
// Append-only: every grant/withdrawal is a new row; "current" consent is the latest by
// capturedAt for a (org, buyer, channel). Immutable history is the defensible posture for a
// consent dispute — mirrors the audit-log philosophy. Enforced by HR-9: no marketing send
// without a GRANTED row here for that (buyer, org, channel); transactional mail is exempt.
export const marketingConsentChannel = pgEnum('marketing_consent_channel', ['EMAIL', 'SMS']);
export const marketingConsentStatus = pgEnum('marketing_consent_status', ['GRANTED', 'WITHDRAWN']);

export const marketingConsent = pgTable(
  'marketing_consent',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id') // tenant (INV-3) — buyer opts in per organizer
      .notNull()
      .references(() => organizations.id),
    userId: uuid('user_id') // the buyer (GUEST or REGISTERED), keyed by email (INV-7)
      .notNull()
      .references(() => users.id),
    channel: marketingConsentChannel('channel').notNull(),
    status: marketingConsentStatus('status').notNull(),
    source: text('source').notNull(), // 'checkout_optin' | 'preference_center' | 'import' | ...
    proofText: text('proof_text'), // exact opt-in language shown at capture (proof of consent)
    ipAddress: text('ip_address'), // captured at opt-in — TCPA/express-consent evidence
    capturedAt: timestamp('captured_at', { withTimezone: true }).notNull().defaultNow(),
    ...timestamps,
  },
  (t) => [
    // Latest row per (org, buyer, channel) is the current state; ordered by capturedAt.
    index('marketing_consent_current_idx').on(t.organizationId, t.userId, t.channel, t.capturedAt),
  ],
);

// ── 2. Checkout demographics (PII — falls under INV-9 PII export/delete + Phase 6 DSAR) ──
// Self-reported buyer data collected at checkout, one record per order. Typed columns for
// the fields we report on; a jsonb bag for the long tail so adding a question is data-only.
// PII: must be wired into the DSAR export/delete path when that lands (INV-9).
export const checkoutDemographics = pgTable(
  'checkout_demographics',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id') // tenant (INV-3), for org-scoped reporting
      .notNull()
      .references(() => organizations.id),
    orderId: uuid('order_id') // one demographics record per order
      .notNull()
      .references(() => orders.id),
    buyerId: uuid('buyer_id')
      .notNull()
      .references(() => users.id),
    postalCode: text('postal_code'), // coarse geo for heat-map / catchment reporting
    ageBand: text('age_band'), // self-reported bucket, e.g. '18-24' (never exact DOB unless needed)
    heardFrom: text('heard_from'), // "how did you hear about this event?"
    attributes: jsonb('attributes').notNull().default('{}'), // long-tail custom questions
    ...timestamps,
  },
  (t) => [
    uniqueIndex('checkout_demographics_order_uq').on(t.orderId),
    index('checkout_demographics_org_idx').on(t.organizationId),
  ],
);

// ── 3. Funnel events (append-only analytics stream for drop-off / conversion metrics) ──
// The lower-funnel steps (HOLD_CREATED, PURCHASED) duplicate ordering state transitions, but
// TOP-of-funnel (EVENT_VIEWED, CHECKOUT_STARTED, ABANDONED) is invisible to ordering and must
// be emitted from apps/web + discovery. Captured here in one place so funnel/drop-off reports
// are a straight query. sessionId ties anonymous pre-auth steps to the eventual buyer — it is
// nullable because server-finalized steps (PURCHASED, emitted from the Stripe webhook where no
// browser session exists) stitch to the funnel via holdGroupId/orderId instead.
export const funnelStep = pgEnum('funnel_step', [
  'EVENT_VIEWED',
  'CHECKOUT_STARTED',
  'HOLD_CREATED',
  'PAYMENT_STARTED',
  'PURCHASED',
  'ABANDONED',
]);

export const funnelEvents = pgTable(
  'funnel_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id') // tenant (INV-3)
      .notNull()
      .references(() => organizations.id),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id),
    step: funnelStep('step').notNull(),
    sessionId: text('session_id'), // anonymous session — stitches the pre-auth funnel (null for server steps)
    userId: uuid('user_id').references(() => users.id), // set once known (post-identify)
    holdGroupId: uuid('hold_group_id').references(() => holdGroups.id),
    orderId: uuid('order_id').references(() => orders.id),
    // Marketing attribution at the moment of the step (mirrors orders.utm_*) for channel reports.
    utmSource: text('utm_source'),
    utmMedium: text('utm_medium'),
    utmCampaign: text('utm_campaign'),
    metadata: jsonb('metadata').notNull().default('{}'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    ...timestamps,
  },
  (t) => [
    index('funnel_events_event_step_idx').on(t.eventId, t.step, t.occurredAt), // funnel queries
    index('funnel_events_session_idx').on(t.sessionId),
    index('funnel_events_org_idx').on(t.organizationId),
  ],
);
