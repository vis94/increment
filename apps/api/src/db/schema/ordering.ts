import {
  pgTable,
  uuid,
  integer,
  text,
  char,
  jsonb,
  timestamp,
  uniqueIndex,
  index,
  check,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { timestamps } from './_helpers';
import { holdGroupStatus, holdStatus, orderStatus } from './enums';
import { ticketTypes, events, discountCodes } from './catalog';
import { users, organizations } from './identity';

// ─── Inventory & Orders context (§7) ────────────────────────────────────────
// The contention-critical core. Stays in the monolith; scaled, never split (ADR-001).

// ONE row per ticket type — the row that gets hot for a hot event (ADR-003).
// available is DERIVED as (total - sold - held), never stored.
// CHECK constraints make overselling impossible at the DB level (INV-1).
export const ticketInventory = pgTable(
  'ticket_inventory',
  {
    ticketTypeId: uuid('ticket_type_id')
      .primaryKey()
      .references(() => ticketTypes.id, { onDelete: 'cascade' }),
    total: integer('total').notNull(),
    sold: integer('sold').notNull().default(0),
    held: integer('held').notNull().default(0),
    ...timestamps,
  },
  (t) => [
    check('inv_total_nonneg', sql`${t.total} >= 0`),
    check('inv_sold_nonneg', sql`${t.sold} >= 0`),
    check('inv_held_nonneg', sql`${t.held} >= 0`),
    check('inv_no_oversell', sql`${t.sold} + ${t.held} <= ${t.total}`),
  ],
);

// The cart — anchors a group of holds and the eventual order (§7.1).
export const holdGroups = pgTable('hold_groups', {
  id: uuid('id').primaryKey().defaultRandom(),
  eventId: uuid('event_id')
    .notNull()
    .references(() => events.id),
  status: holdGroupStatus('status').notNull().default('ACTIVE'),
  ...timestamps,
});

// A held quantity of one ticket type (AVAILABLE → HELD). expiresAt drives the
// sweeper (§7.5); the (status, expiresAt) index makes that scan cheap.
export const holds = pgTable(
  'holds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    holdGroupId: uuid('hold_group_id')
      .notNull()
      .references(() => holdGroups.id, { onDelete: 'cascade' }),
    ticketTypeId: uuid('ticket_type_id')
      .notNull()
      .references(() => ticketTypes.id),
    qty: integer('qty').notNull(),
    status: holdStatus('status').notNull().default('ACTIVE'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    ...timestamps,
  },
  (t) => [
    index('holds_group_idx').on(t.holdGroupId),
    index('holds_sweep_idx').on(t.status, t.expiresAt),
    check('holds_qty_pos', sql`${t.qty} > 0`),
  ],
);

// An order. amount/fee are server-computed (INV-5). idempotencyKey + paymentIntentId
// are uniquely constrained to prevent duplicate orders / double charges (§7.2, F3, F7).
export const orders = pgTable(
  'orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    holdGroupId: uuid('hold_group_id')
      .notNull()
      .references(() => holdGroups.id),
    buyerId: uuid('buyer_id') // GUEST or REGISTERED user (§4.2, INV-7)
      .notNull()
      .references(() => users.id),
    organizationId: uuid('organization_id') // tenant (INV-3)
      .notNull()
      .references(() => organizations.id),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id),
    status: orderStatus('status').notNull().default('PENDING_PAYMENT'),
    // Full money breakdown, all server-computed (INV-5), stored not derived — so reporting and
    // support always see exactly what the buyer was charged even as fee/tax/discount logic evolves.
    // Invariant (CHECK below): amount = subtotal − discount + tax + fee.
    subtotalCents: integer('subtotal_cents').notNull().default(0), // face value (Σ qty·unit price)
    discountCents: integer('discount_cents').notNull().default(0), // promo code reduction (ADR: discounts)
    taxCents: integer('tax_cents').notNull().default(0), // sales tax collected (ADR-011)
    feeCents: integer('fee_cents').notNull(), // platform fee, charged on top
    amountCents: integer('amount_cents').notNull(), // total the buyer pays
    currency: char('currency', { length: 3 }).notNull(),
    discountCodeId: uuid('discount_code_id').references(() => discountCodes.id), // applied code, if any
    // Marketing attribution — which channel/campaign drove the sale (for organizer reporting).
    utmSource: text('utm_source'),
    utmMedium: text('utm_medium'),
    utmCampaign: text('utm_campaign'),
    paymentIntentId: text('payment_intent_id'),
    idempotencyKey: text('idempotency_key').notNull(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('orders_idempotency_key_uq').on(t.idempotencyKey),
    uniqueIndex('orders_payment_intent_uq').on(t.paymentIntentId), // multiple NULLs allowed in PG
    index('orders_buyer_idx').on(t.buyerId),
    index('orders_org_idx').on(t.organizationId),
    index('orders_event_idx').on(t.eventId), // per-event sales reporting
    check('orders_subtotal_nonneg', sql`${t.subtotalCents} >= 0`),
    check('orders_discount_nonneg', sql`${t.discountCents} >= 0`),
    check('orders_tax_nonneg', sql`${t.taxCents} >= 0`),
    check('orders_fee_nonneg', sql`${t.feeCents} >= 0`),
    // Money-integrity guard: the parts must always reconcile to the charged total.
    check(
      'orders_amount_breakdown',
      sql`${t.amountCents} = ${t.subtotalCents} - ${t.discountCents} + ${t.taxCents} + ${t.feeCents}`,
    ),
  ],
);

// Append-only lifecycle log for an order (support/debugging — "what happened to this order?").
// One row per state transition; never updated or deleted. Complements the single status column.
export const orderEvents = pgTable(
  'order_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    type: text('type').notNull(), // 'created' | 'paid' | 'payment_failed' | 'refunded' | 'cancelled' | ...
    fromStatus: text('from_status'),
    toStatus: text('to_status'),
    actorUserId: uuid('actor_user_id').references(() => users.id), // NULL ⇒ system/webhook
    metadata: jsonb('metadata'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('order_events_order_idx').on(t.orderId, t.createdAt)],
);

// Per-ticket-type line of an order. Drives held→sold finalization and ticket issuance.
export const orderItems = pgTable(
  'order_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    ticketTypeId: uuid('ticket_type_id')
      .notNull()
      .references(() => ticketTypes.id),
    qty: integer('qty').notNull(),
    unitPriceCents: integer('unit_price_cents').notNull(),
    taxCents: integer('tax_cents').notNull().default(0), // per-line sales tax (ADR-011)
    ...timestamps,
  },
  (t) => [
    index('order_items_order_idx').on(t.orderId),
    check('order_items_qty_pos', sql`${t.qty} > 0`),
  ],
);

// One row per promo code applied to an order — the redemption record that enforces
// max/per-buyer caps and is the source of marketing attribution for organizer reporting.
export const discountRedemptions = pgTable(
  'discount_redemptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    discountCodeId: uuid('discount_code_id')
      .notNull()
      .references(() => discountCodes.id),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    buyerId: uuid('buyer_id')
      .notNull()
      .references(() => users.id),
    amountCents: integer('amount_cents').notNull(), // discount actually applied
    ...timestamps,
  },
  (t) => [
    uniqueIndex('discount_redemptions_code_order_uq').on(t.discountCodeId, t.orderId),
    index('discount_redemptions_code_buyer_idx').on(t.discountCodeId, t.buyerId),
  ],
);

// Client idempotency for POST /holds and POST /orders (§7.2). Replay returns the
// stored response keyed by the client-supplied Idempotency-Key.
export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    key: text('key').notNull(),
    requestHash: text('request_hash').notNull(),
    responseStatus: integer('response_status'),
    responseBody: jsonb('response_body'),
    ...timestamps,
  },
  (t) => [uniqueIndex('idempotency_keys_key_uq').on(t.key)],
);
