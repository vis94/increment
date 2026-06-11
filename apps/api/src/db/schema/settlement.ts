import { pgTable, uuid, integer, text, char, index, uniqueIndex } from 'drizzle-orm/pg-core';
import { timestamps } from './_helpers';
import { paymentProvider, paymentStatus, refundStatus } from './enums';
import { orders } from './ordering';
import { organizations } from './identity';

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
    status: paymentStatus('status').notNull().default('PENDING'),
    amountCents: integer('amount_cents').notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    ...timestamps,
  },
  (t) => [
    index('payments_order_idx').on(t.orderId),
    uniqueIndex('payments_provider_pi_uq').on(t.providerPaymentIntentId),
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
    ...timestamps,
  },
  (t) => [index('refunds_payment_idx').on(t.paymentId)],
);
