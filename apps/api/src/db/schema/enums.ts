import { pgEnum } from 'drizzle-orm/pg-core';

// Shared Postgres enums. Defined once here and referenced across context schemas so the
// underlying enum types are created a single time by drizzle-kit.

// Identity (§4.1, §4.2)
export const userStatus = pgEnum('user_status', ['GUEST', 'REGISTERED']);
export const roleScope = pgEnum('role_scope', ['PLATFORM', 'ORG']);

// Catalog
export const eventStatus = pgEnum('event_status', ['DRAFT', 'PUBLISHED', 'CANCELLED', 'COMPLETED']);
export const ticketTypeStatus = pgEnum('ticket_type_status', ['ACTIVE', 'HIDDEN']);

// Ordering (§7) — reservation lifecycle
export const holdGroupStatus = pgEnum('hold_group_status', ['ACTIVE', 'CONVERTED', 'EXPIRED']);
// RESERVED = payment in flight (§6). A hold is flipped ACTIVE → RESERVED at order creation so
// the sweeper (which only releases ACTIVE) cannot pull inventory out from under an in-flight
// payment; abandoned RESERVED holds are reclaimed separately once the payment window lapses.
export const holdStatus = pgEnum('hold_status', ['ACTIVE', 'RESERVED', 'CONVERTED', 'EXPIRED', 'RELEASED']);
export const orderStatus = pgEnum('order_status', [
  'PENDING_PAYMENT',
  'PAID',
  'PAYMENT_FAILED',
  'REFUNDED',
  'PARTIALLY_REFUNDED',
  'CANCELLED',
]);

// Settlement (§8)
export const paymentProvider = pgEnum('payment_provider', ['STRIPE_CONNECT']);
export const paymentStatus = pgEnum('payment_status', ['PENDING', 'SUCCEEDED', 'FAILED']);
export const refundStatus = pgEnum('refund_status', ['PENDING', 'SUCCEEDED', 'FAILED']);

// Fulfillment (ADR-009)
export const ticketStatus = pgEnum('ticket_status', ['ISSUED', 'REDEEMED', 'REVOKED']);
export const signingKeyStatus = pgEnum('signing_key_status', ['ACTIVE', 'RETIRED']);
