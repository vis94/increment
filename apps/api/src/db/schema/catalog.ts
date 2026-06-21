import {
  pgTable,
  uuid,
  text,
  integer,
  char,
  doublePrecision,
  jsonb,
  timestamp,
  boolean,
  uniqueIndex,
  index,
  primaryKey,
  check,
} from 'drizzle-orm/pg-core';

// A free-form info/FAQ block on an event ("Parking", "Accessibility", "FAQ"). Display-only,
// ordered, variable-length — stored as a JSONB array on the event (not a child table) since it
// is never queried independently. Adding a field here is backward-compatible.
export interface EventInfoSection {
  heading: string;
  body: string;
}
import { sql } from 'drizzle-orm';
import { timestamps } from './_helpers';
import { eventStatus, ticketTypeStatus, ageRestriction, discountType, discountStatus } from './enums';
import { organizations } from './identity';

// A physical venue/location an event happens at. Org-scoped (INV-3) and reusable across an
// organizer's events. NOT a tenancy/scoping layer (vision NS-4) — purely event-level data:
// drives the event page's location block and discovery's location surfacing.
export const venues = pgTable(
  'venues',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id') // tenant (INV-3)
      .notNull()
      .references(() => organizations.id),
    name: text('name').notNull(),
    address1: text('address1'),
    address2: text('address2'),
    city: text('city'),
    region: text('region'), // state / province
    postalCode: text('postal_code'),
    country: char('country', { length: 2 }).notNull().default('US'), // ISO-3166-1 alpha-2
    latitude: doublePrecision('latitude'),
    longitude: doublePrecision('longitude'),
    googlePlaceId: text('google_place_id'), // Google Places place_id when added via autocomplete
    timezone: text('timezone'), // IANA; convenience for auto-filling an event's timezone
    ...timestamps,
  },
  (t) => [index('venues_org_idx').on(t.organizationId)],
);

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
    subtitle: text('subtitle'), // short tagline shown under the title
    slug: text('slug').notNull(),
    description: text('description'),
    imageUrl: text('image_url'), // cover/poster URL (http[s]); NULL ⇒ buyer UI shows a placeholder
    refundPolicy: text('refund_policy'), // shown on the event page; may feed refund logic later
    infoSections: jsonb('info_sections') // ordered FAQ/info blocks (display-only)
      .$type<EventInfoSection[]>()
      .notNull()
      .default([]),
    category: text('category'), // discovery facet (music/comedy/…); validated against a known set
    ageRestriction: ageRestriction('age_restriction'), // NULL ⇒ unspecified
    venueId: uuid('venue_id').references(() => venues.id), // NULL ⇒ no location set yet
    status: eventStatus('status').notNull().default('DRAFT'),
    doorsAt: timestamp('doors_at', { withTimezone: true }), // gates open (may precede startsAt)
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
    priceCents: integer('price_cents').notNull(), // INV-5 (minor units); 0 = free/comp tier
    currency: char('currency', { length: 3 }).notNull(),
    // Authored capacity (how many of this tier the organizer is selling). Seeds
    // ticket_inventory.total at publish; ticket_inventory then tracks live sold/held (INV-1).
    quantityTotal: integer('quantity_total').notNull(),
    maxPerOrder: integer('max_per_order'),
    sortOrder: integer('sort_order').notNull().default(0),
    status: ticketTypeStatus('status').notNull().default('ACTIVE'),
    // Sales-tax behavior (ADR-011). Whether this tier's price is taxable; the rate itself is
    // resolved at checkout by the tax provider from jurisdiction, not stored here.
    taxable: boolean('taxable').notNull().default(true),
    ...timestamps,
  },
  (t) => [
    index('ticket_types_event_idx').on(t.eventId),
    check('ticket_types_price_nonneg', sql`${t.priceCents} >= 0`),
    check('ticket_types_qty_nonneg', sql`${t.quantityTotal} >= 0`),
  ],
);

// A performer/act on an event's lineup (music-first, but works for any act). Display-only + ordered.
// Spotify integration is EMBED-ONLY: when spotifyArtistId is set, the event page renders the artist's
// embedded Spotify player (which auto-plays their top tracks) — no Spotify API or credentials needed.
// An act with no Spotify id (comedy/speaker) just shows its name. Per-event lineup for now; promoting
// to a reusable org-level artist library later is additive (add an artists table + a nullable FK here).
export const eventPerformers = pgTable(
  'event_performers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    organizationId: uuid('organization_id') // denormalized tenant for direct scoping (INV-3)
      .notNull()
      .references(() => organizations.id),
    name: text('name').notNull(),
    // base62 id parsed from an open.spotify.com/artist/<id> link; NULL ⇒ name-only (no player).
    spotifyArtistId: text('spotify_artist_id'),
    // Canonical artist data from the Spotify API (full-API mode), filled server-side on add. Image
    // is HOTLINKED to Spotify's CDN per their Developer Policy (never re-hosted). NULL in embed-only
    // / manual mode — the embed still renders from spotifyArtistId.
    imageUrl: text('image_url'),
    genres: jsonb('genres').$type<string[]>(),
    spotifyUrl: text('spotify_url'),
    headliner: boolean('headliner').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps,
  },
  (t) => [index('event_performers_event_idx').on(t.eventId)],
);

// A promotional / discount code (marketing surface). Org-scoped; optionally pinned to one event.
// Pricing impact is computed SERVER-SIDE at order time (INV-5) — the client never sends amounts.
export const discountCodes = pgTable(
  'discount_codes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id') // tenant (INV-3)
      .notNull()
      .references(() => organizations.id),
    eventId: uuid('event_id').references(() => events.id, { onDelete: 'cascade' }), // NULL ⇒ all org events
    code: text('code').notNull(), // stored uppercased; matched case-insensitively
    type: discountType('type').notNull(),
    value: integer('value').notNull(), // PERCENT ⇒ basis points (1000 = 10%); FIXED ⇒ cents off
    maxRedemptions: integer('max_redemptions'), // NULL ⇒ unlimited
    perBuyerLimit: integer('per_buyer_limit'), // NULL ⇒ unlimited per buyer
    timesRedeemed: integer('times_redeemed').notNull().default(0), // atomic counter for cap enforcement
    startsAt: timestamp('starts_at', { withTimezone: true }),
    endsAt: timestamp('ends_at', { withTimezone: true }),
    status: discountStatus('status').notNull().default('ACTIVE'),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('discount_codes_org_code_uq').on(t.organizationId, t.code),
    index('discount_codes_event_idx').on(t.eventId),
    check('discount_value_pos', sql`${t.value} > 0`),
    // a percentage discount can't exceed 100% (10000 bps); fixed codes are unbounded here
    check('discount_percent_max', sql`${t.type} <> 'PERCENT' OR ${t.value} <= 10000`),
    check('discount_redeemed_nonneg', sql`${t.timesRedeemed} >= 0`),
  ],
);

// Restricts a code to specific ticket types. NO rows ⇒ the code applies to every type on the
// event(s). Lets organizers run e.g. "VIP-only" or "GA early-bird" promos.
export const discountCodeTicketTypes = pgTable(
  'discount_code_ticket_types',
  {
    discountCodeId: uuid('discount_code_id')
      .notNull()
      .references(() => discountCodes.id, { onDelete: 'cascade' }),
    ticketTypeId: uuid('ticket_type_id')
      .notNull()
      .references(() => ticketTypes.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.discountCodeId, t.ticketTypeId] })],
);
