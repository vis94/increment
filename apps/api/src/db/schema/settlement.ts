import { pgTable, uuid, integer, text, char, timestamp, index, uniqueIndex } from 'drizzle-orm/pg-core';
import { timestamps } from './_helpers';
import { paymentProvider, paymentStatus, refundStatus, disputeStatus, payoutStatus } from './enums';
import { orders } from './ordering';
import { organizations, users } from './identity';

// ─── Settlement context (§8) ─────────────────────────────────────────────────
// Money movement. Only this context calls the Stripe SDK (HR-1). MoR-ready (ADR-002):
// the tables here are provider-agnostic; a future ledger reuses organizer_earnings.

// INV-4 — written on EVERY order regardless of payment model. The future MoR ledger's
// truth source, so no historical back-fill is needed when MoR is adopted.
export const organizerEarnings = pgTable(
  'organizer_earnings',
  {
    orderId: uuid('order_id')
      .primaryKey()
      .references(() => orders.id, { onDelete: 'cascade' }),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    grossCents: integer('gross_cents').notNull(),
    feeCents: integer('fee_cents').notNull(),
    netCents: integer('net_cents').notNull(),
    taxCents: integer('tax_cents').notNull().default(0), // sales tax collected, organizer-remitted (ADR-011)
    currency: char('currency', { length: 3 }).notNull(),
    ...timestamps,
  },
  (t) => [index('organizer_earnings_org_idx').on(t.organizationId)],
);

// A charge against a buyer. provider is an enum so additional providers (MoR/multi-PSP)
// slot in without schema change. providerPaymentIntentId mirrors orders.paymentIntentId.
export const payments = pgTable(
  'payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id),
    provider: paymentProvider('provider').notNull().default('STRIPE_CONNECT'),
    providerPaymentIntentId: text('provider_payment_intent_id'),
    providerChargeId: text('provider_charge_id'), // Stripe charge id (ch_…) — refunds/disputes link here
    status: paymentStatus('status').notNull().default('PENDING'),
    amountCents: integer('amount_cents').notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    // Card metadata for support + fraud triage ("which card? is this a stolen-card pattern?").
    // Non-PCI fields only (brand/last4/country) — never the PAN.
    cardBrand: text('card_brand'),
    cardLast4: char('card_last4', { length: 4 }),
    cardCountry: char('card_country', { length: 2 }),
    processingFeeCents: integer('processing_fee_cents'), // Stripe's fee — for Phase 5 reconciliation
    ...timestamps,
  },
  (t) => [
    index('payments_order_idx').on(t.orderId),
    uniqueIndex('payments_provider_pi_uq').on(t.providerPaymentIntentId),
  ],
);

// A chargeback/dispute raised by the buyer's bank (Stripe charge.dispute.*). Real money at risk,
// so it's first-class: tracked through its lifecycle with the evidence deadline surfaced to support.
export const disputes = pgTable(
  'disputes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    paymentId: uuid('payment_id')
      .notNull()
      .references(() => payments.id),
    providerDisputeId: text('provider_dispute_id'), // Stripe dispute id (dp_…)
    amountCents: integer('amount_cents').notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    status: disputeStatus('status').notNull(),
    reason: text('reason'),
    evidenceDueBy: timestamp('evidence_due_by', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index('disputes_payment_idx').on(t.paymentId),
    uniqueIndex('disputes_provider_id_uq').on(t.providerDisputeId),
  ],
);

// A payout of accumulated earnings to an organizer's connected account (Phase 5). Under Connect
// Stripe schedules these; we mirror payout.* webhooks here so organizers can see "when/how much".
export const payouts = pgTable(
  'payouts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    providerPayoutId: text('provider_payout_id'), // Stripe payout id (po_…)
    amountCents: integer('amount_cents').notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    status: payoutStatus('status').notNull().default('PENDING'),
    arrivalDate: timestamp('arrival_date', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index('payouts_org_idx').on(t.organizationId),
    uniqueIndex('payouts_provider_id_uq').on(t.providerPayoutId),
  ],
);

// Stripe webhook idempotency (§7.2 #3, F6). Every processed Stripe event id is recorded
// here inside the SAME transaction that applies its effect, so a duplicate/retried
// delivery is a no-op — the insert collides on the PK and the handler short-circuits.
export const processedWebhookEvents = pgTable('processed_webhook_events', {
  eventId: text('event_id').primaryKey(), // Stripe event id (evt_...)
  type: text('type').notNull(), // e.g. 'payment_intent.succeeded'
  ...timestamps,
});

// A refund against a payment (F10). reason captured for dispute/audit trails.
export const refunds = pgTable(
  'refunds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    paymentId: uuid('payment_id')
      .notNull()
      .references(() => payments.id),
    providerRefundId: text('provider_refund_id'),
    amountCents: integer('amount_cents').notNull(),
    status: refundStatus('status').notNull().default('PENDING'),
    reason: text('reason'),
    // Who issued it — a support/admin user, or NULL for system/automatic (e.g. F5 unfulfillable
    // auto-refund). Pairs with the audit_log (INV-9) so every refund is attributable.
    initiatedByUserId: uuid('initiated_by_user_id').references(() => users.id),
    ...timestamps,
  },
  (t) => [index('refunds_payment_idx').on(t.paymentId)],
);
