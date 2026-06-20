import { pgEnum } from 'drizzle-orm/pg-core';

// Shared Postgres enums. Defined once here and referenced across context schemas so the
// underlying enum types are created a single time by drizzle-kit.

// Identity (§4.1, §4.2)
export const userStatus = pgEnum('user_status', ['GUEST', 'REGISTERED']);
export const roleScope = pgEnum('role_scope', ['PLATFORM', 'ORG']);
// Self-reported gender for attendee demographics (collected at signup; used for event analytics +
// targeted marketing). PREFER_NOT_TO_SAY is a real captured value (distinct from NULL = never asked).
export const gender = pgEnum('gender', ['FEMALE', 'MALE', 'NONBINARY', 'OTHER', 'PREFER_NOT_TO_SAY']);

// Catalog
export const eventStatus = pgEnum('event_status', ['DRAFT', 'PUBLISHED', 'CANCELLED', 'COMPLETED']);
export const ticketTypeStatus = pgEnum('ticket_type_status', ['ACTIVE', 'HIDDEN']);
// Door age policy shown on the event page (NULL ⇒ unspecified).
export const ageRestriction = pgEnum('age_restriction', [
  'ALL_AGES',
  'AGES_16_PLUS',
  'AGES_18_PLUS',
  'AGES_21_PLUS',
]);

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
// Append-only door scan outcome (INV-8). Every scan attempt is logged, including rejects,
// so duplicate/invalid scans are auditable for staff review.
export const scanResult = pgEnum('scan_result', ['ADMITTED', 'DUPLICATE', 'REVOKED', 'INVALID']);

// Catalog — discounts/promo codes (marketing). value is basis points for PERCENT, cents for FIXED.
export const discountType = pgEnum('discount_type', ['PERCENT', 'FIXED']);
export const discountStatus = pgEnum('discount_status', ['ACTIVE', 'DISABLED']);

// Identity — org/staff invitations (staff onboarding + admin-invite-organizer, ADR-012).
export const invitationStatus = pgEnum('invitation_status', ['PENDING', 'ACCEPTED', 'REVOKED', 'EXPIRED']);

// Settlement — disputes/chargebacks (Stripe charge.dispute.*) and payouts to organizers (Phase 5).
export const disputeStatus = pgEnum('dispute_status', ['NEEDS_RESPONSE', 'UNDER_REVIEW', 'WON', 'LOST']);
export const payoutStatus = pgEnum('payout_status', ['PENDING', 'IN_TRANSIT', 'PAID', 'FAILED']);

// Notifications — delivery log (email/SMS) for support debugging ("did the ticket email send?").
export const notificationChannel = pgEnum('notification_channel', ['EMAIL', 'SMS']);
export const notificationStatus = pgEnum('notification_status', [
  'QUEUED',
  'SENT',
  'DELIVERED',
  'BOUNCED',
  'FAILED',
]);
