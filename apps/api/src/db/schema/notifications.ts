import { pgTable, uuid, text, timestamp, index, uniqueIndex } from 'drizzle-orm/pg-core';
import { timestamps } from './_helpers';
import { notificationChannel, notificationStatus } from './enums';
import { users } from './identity';
import { orders } from './ordering';

// ─── Notifications delivery log (Notifications context) ───────────────────────
// A record of every email/SMS the platform sent — so support can answer "did the buyer get
// their tickets / receipt?" and so bounces/complaints (CAN-SPAM, deliverability) have a home.
// The actual sending is the Phase 4 notifications worker; this is its durable audit trail,
// updated as provider webhooks report delivery/bounce.
export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    channel: notificationChannel('channel').notNull(),
    kind: text('kind').notNull(), // 'order_confirmation' | 'ticket_delivery' | 'event_update' | ...
    toAddress: text('to_address').notNull(), // email or E.164 phone the message was sent to
    userId: uuid('user_id').references(() => users.id),
    orderId: uuid('order_id').references(() => orders.id),
    status: notificationStatus('status').notNull().default('QUEUED'),
    providerMessageId: text('provider_message_id'), // ESP/SMS provider id, for delivery correlation
    error: text('error'), // failure/bounce detail
    sentAt: timestamp('sent_at', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index('notifications_user_idx').on(t.userId),
    index('notifications_order_idx').on(t.orderId),
    // Send idempotency: at most one message per (order, kind) — so the at-least-once
    // send-confirmation worker (HR-6) never double-emails a buyer their order/tickets.
    // orderId is nullable; PG allows multiple NULLs, so non-order mail is unconstrained.
    uniqueIndex('notifications_order_kind_uq').on(t.orderId, t.kind),
  ],
);
