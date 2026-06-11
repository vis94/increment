import { pgTable, uuid, text, timestamp, index } from 'drizzle-orm/pg-core';
import { timestamps } from './_helpers';
import { ticketStatus, signingKeyStatus } from './enums';
import { orders, orderItems } from './ordering';
import { ticketTypes, events } from './catalog';
import { users, organizations } from './identity';

// ─── Fulfillment context (ADR-009) ───────────────────────────────────────────
// Issued tickets, QR signing keys, and door redemption.

// Ed25519 key metadata. Stores PUBLIC keys only. The PRIVATE key lives in a secret
// manager / KMS, referenced by secretRef — NEVER stored here or shipped to scanners
// (HR-8). kid is embedded in each ticket's signed token to enable rotation.
export const signingKeys = pgTable('signing_keys', {
  kid: text('kid').primaryKey(),
  algorithm: text('algorithm').notNull().default('ED25519'),
  publicKey: text('public_key').notNull(),
  secretRef: text('secret_ref').notNull(), // pointer to KMS/secret-manager location of the private key
  status: signingKeyStatus('status').notNull().default('ACTIVE'),
  ...timestamps,
});

// An issued ticket. `id` is the ticket_id carried in the signed token payload
// { kid, ticket_id, event_id, ticket_type_id, issued_at }. Redemption is single-use:
// online scan = atomic check-and-set on redeemedAt (INV-8); offline scans reconcile
// first-scan-wins. revokedAt feeds the scanner revocation list (refunds/cancellations).
export const tickets = pgTable(
  'tickets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id),
    orderItemId: uuid('order_item_id')
      .notNull()
      .references(() => orderItems.id),
    ticketTypeId: uuid('ticket_type_id')
      .notNull()
      .references(() => ticketTypes.id),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id),
    organizationId: uuid('organization_id') // tenant (INV-3)
      .notNull()
      .references(() => organizations.id),
    buyerId: uuid('buyer_id')
      .notNull()
      .references(() => users.id),
    status: ticketStatus('status').notNull().default('ISSUED'),
    kid: text('kid') // signing key used for this ticket's token
      .notNull()
      .references(() => signingKeys.kid),
    issuedAt: timestamp('issued_at', { withTimezone: true }).notNull().defaultNow(),
    redeemedAt: timestamp('redeemed_at', { withTimezone: true }),
    redeemedByDevice: text('redeemed_by_device'),
    redeemedGate: text('redeemed_gate'),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index('tickets_order_idx').on(t.orderId),
    index('tickets_event_status_idx').on(t.eventId, t.status), // scanning + revocation-list queries
  ],
);
