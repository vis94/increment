import { pgTable, uuid, text, integer, char, timestamp, uniqueIndex, index } from 'drizzle-orm/pg-core';
import { timestamps } from './_helpers';
import { eventStatus, ticketTypeStatus } from './enums';
import { organizations } from './identity';

// ─── Catalog context ────────────────────────────────────────────────────────
// The organizer's authoring surface: events and their ticket types (tiered GA).

export const events = pgTable(
  'events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id') // tenant (INV-3)
      .notNull()
      .references(() => organizations.id),
    title: text('title').notNull(),
    slug: text('slug').notNull(),
    description: text('description'),
    status: eventStatus('status').notNull().default('DRAFT'),
    startsAt: timestamp('starts_at', { withTimezone: true }),
    endsAt: timestamp('ends_at', { withTimezone: true }),
    timezone: text('timezone'),
    currency: char('currency', { length: 3 }).notNull(), // ISO-4217, e.g. 'USD'
    // Optional per-event fee override (ADR-002). NULL ⇒ fall back to the organization's
    // fee config, then the platform default. Resolved server-side at order time (INV-5).
    feeBps: integer('fee_bps'),
    feeFlatCents: integer('fee_flat_cents'),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('events_org_slug_uq').on(t.organizationId, t.slug),
    index('events_org_idx').on(t.organizationId),
  ],
);

// A purchasable tier (General Admission, VIP, …). No reserved seating — inventory
// is a per-type counter (see ticket_inventory in ordering).
export const ticketTypes = pgTable(
  'ticket_types',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    organizationId: uuid('organization_id') // denormalized tenant for direct scoping (INV-3)
      .notNull()
      .references(() => organizations.id),
    name: text('name').notNull(), // 'General Admission', 'VIP', ...
    description: text('description'),
    priceCents: integer('price_cents').notNull(), // INV-5 (minor units)
    currency: char('currency', { length: 3 }).notNull(),
    maxPerOrder: integer('max_per_order'),
    sortOrder: integer('sort_order').notNull().default(0),
    status: ticketTypeStatus('status').notNull().default('ACTIVE'),
    ...timestamps,
  },
  (t) => [index('ticket_types_event_idx').on(t.eventId)],
);
