import { pgTable, uuid, text, boolean, timestamp, smallint, index, uniqueIndex } from 'drizzle-orm/pg-core';
import { timestamps } from './_helpers';
import { ticketStatus, signingKeyStatus, scanResult } from './enums';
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
    // 1-based position of this ticket WITHIN its order item (a line of qty N yields seq 1..N).
    // Together with orderItemId it gives each ticket a deterministic identity, so the
    // at-least-once issue-tickets worker (F11) is idempotent: a retry collides on the unique
    // index below and inserts nothing rather than minting duplicate tickets.
    seq: smallint('seq').notNull(),
    ticketTypeId: uuid('ticket_type_id')
      .notNull()
      .references(() => ticketTypes.id),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id),
    organizationId: uuid('organization_id') // tenant (INV-3)
      .notNull()
      .references(() => organizations.id),
    buyerId: uuid('buyer_id') // who PURCHASED the ticket
      .notNull()
      .references(() => users.id),
    // Who the ticket is FOR (the holder/attendee) — distinct from the buyer. One buyer can hold
    // tickets for many attendees; transfers (Phase 6) reassign these. NULL ⇒ attendee = buyer.
    attendeeName: text('attendee_name'),
    attendeeEmail: text('attendee_email'), // normalized
    attendeeUserId: uuid('attendee_user_id').references(() => users.id),
    status: ticketStatus('status').notNull().default('ISSUED'),
    kid: text('kid') // signing key used for this ticket's token
      .notNull()
      .references(() => signingKeys.kid),
    // The signed compact-JWS QR token (header.payload.signature, EdDSA). Stored so re-sends
    // / "my tickets" re-downloads never need to re-call the KMS signer. The private key is
    // never here — only this already-signed public token (HR-8).
    token: text('token'),
    issuedAt: timestamp('issued_at', { withTimezone: true }).notNull().defaultNow(),
    // Final redemption state (INV-8). The per-attempt history (incl. rejected dup scans) lives in
    // ticket_scans; these columns are the authoritative "was it used, by whom, where".
    redeemedAt: timestamp('redeemed_at', { withTimezone: true }),
    redeemedByDevice: text('redeemed_by_device'),
    redeemedGate: text('redeemed_gate'),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index('tickets_order_idx').on(t.orderId),
    index('tickets_event_status_idx').on(t.eventId, t.status), // scanning + revocation-list queries
    index('tickets_attendee_email_idx').on(t.attendeeEmail), // "my tickets" / attendee lookup
    // Idempotency key for issuance (F11): one ticket per (order item, seq). A retried
    // issue-tickets job inserts with onConflictDoNothing and is a no-op.
    uniqueIndex('tickets_item_seq_uq').on(t.orderItemId, t.seq),
  ],
);

// Append-only door-scan log (INV-8). EVERY scan attempt is recorded — admits AND rejects
// (duplicate, revoked, invalid) — so "who actually checked in" is answerable and offline
// first-scan-wins reconciliation + staff review of duplicates have a source of truth. The
// tickets.redeemed* columns hold the winning scan; this table holds the full attempt history.
export const ticketScans = pgTable(
  'ticket_scans',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ticketId: uuid('ticket_id')
      .notNull()
      .references(() => tickets.id),
    eventId: uuid('event_id') // denormalized for per-event/live check-in queries
      .notNull()
      .references(() => events.id),
    result: scanResult('result').notNull(),
    device: text('device'),
    gate: text('gate'),
    online: boolean('online').notNull().default(true), // false ⇒ offline scan reconciled on reconnect
    scannedByUserId: uuid('scanned_by_user_id').references(() => users.id), // door-staff member
    scannedAt: timestamp('scanned_at', { withTimezone: true }).notNull().defaultNow(), // when admitted at the gate
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(), // when ingested (differs if offline)
  },
  (t) => [
    index('ticket_scans_ticket_idx').on(t.ticketId),
    index('ticket_scans_event_idx').on(t.eventId, t.scannedAt),
  ],
);

// Scoped bearer tokens for the door-scanner app (ADR-008: the scanner authenticates with an
// API access token, NOT a Clerk cookie — so a shared gate device needs no per-staff login).
// A token admits exactly ONE event and carries the ticket:scan permission; the AuthGuard
// resolves it into a narrow Principal. Only a SHA-256 hash is stored (never the raw token),
// like organization_invitations. Instant revocation = set revokedAt (the reason cookies were
// chosen over JWT-in-localStorage elsewhere — ADR-008). Issued by an org.owner.
export const scanTokens = pgTable(
  'scan_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id') // tenant (INV-3)
      .notNull()
      .references(() => organizations.id),
    eventId: uuid('event_id') // the single event this token may scan
      .notNull()
      .references(() => events.id),
    tokenHash: text('token_hash').notNull(), // SHA-256 of the raw token; the raw is shown once at issue
    label: text('label'), // human label, e.g. "Main gate iPad"
    createdByUserId: uuid('created_by_user_id') // the org.owner who issued it (audit)
      .notNull()
      .references(() => users.id),
    expiresAt: timestamp('expires_at', { withTimezone: true }), // NULL ⇒ no expiry (rely on revoke)
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('scan_tokens_hash_uq').on(t.tokenHash),
    index('scan_tokens_event_idx').on(t.eventId),
  ],
);
