import type { PgDatabase } from 'drizzle-orm/pg-core';
import type { events, eventPerformers, ticketTypes, venues } from '../../db/schema/catalog';

// A priced line being purchased — the input the discount engine needs to compute a reduction.
export interface DiscountLine {
  ticketTypeId: string;
  qty: number;
  unitPriceCents: number;
}

export interface ResolveDiscountInput {
  organizationId: string;
  eventId: string;
  code: string | null | undefined; // no code ⇒ resolves to null (no discount)
  buyerId: string;
  lines: DiscountLine[];
}

export interface ResolvedDiscount {
  discountCodeId: string;
  amountCents: number; // the reduction to apply, ≥ 0 and ≤ the applicable subtotal
}

export interface RecordRedemptionInput {
  discountCodeId: string;
  orderId: string;
  buyerId: string;
  amountCents: number;
}

// Public read seam for the Catalog context (HR-2). Other modules (e.g. ordering, for pricing
// during checkout) may read catalog data ONLY through this interface — never by importing
// catalog's tables directly. CatalogService implements it; OrderingModule injects the token.
export const CATALOG_PROVIDER = Symbol('CATALOG_PROVIDER');

export type CatalogEvent = typeof events.$inferSelect;
export type CatalogTicketType = typeof ticketTypes.$inferSelect;
export type CatalogVenue = typeof venues.$inferSelect;
export type CatalogPerformer = typeof eventPerformers.$inferSelect;

export interface CatalogProvider {
  // The event, or null if it doesn't exist. Callers check `status === 'PUBLISHED'` before sale.
  getEvent(eventId: string): Promise<CatalogEvent | null>;
  // All ticket types for an event (any status); the caller filters to sellable ones.
  getTicketTypes(eventId: string): Promise<CatalogTicketType[]>;
  // Public discovery reads:
  // PUBLISHED events only, paginated, soonest-first — the marketplace listing. Optional
  // category facet narrows the listing (the Discover category chips).
  listPublishedEvents(opts: {
    limit: number;
    offset: number;
    category?: string | null;
  }): Promise<CatalogEvent[]>;
  // Resolve an event within an org by its slug (the SEO URL /e/:orgSlug/:eventSlug).
  getEventBySlug(organizationId: string, slug: string): Promise<CatalogEvent | null>;
  // Batched ticket types for several events at once (avoids N+1 on the listing page).
  getTicketTypesForEvents(eventIds: string[]): Promise<CatalogTicketType[]>;
  // An event's lineup (ordered: headliners first, then sortOrder) — for the public event page.
  getPerformers(eventId: string): Promise<CatalogPerformer[]>;
  // Batched venue lookup for the listing/event page (avoids N+1 on location).
  getVenuesByIds(ids: string[]): Promise<CatalogVenue[]>;
  // Validate a promo code against the order and compute its reduction. Returns null if no code
  // was supplied; throws (4xx) if the code is unknown/inactive/expired/maxed/inapplicable.
  resolveDiscount(input: ResolveDiscountInput): Promise<ResolvedDiscount | null>;
  // Record a redemption INSIDE the order transaction (atomic with order creation): increments the
  // code's redeemed counter under a cap guard (race-safe) and writes the redemption row. The `tx`
  // is the caller's open transaction so the whole order rolls back if the cap was just exhausted.
  recordRedemption(tx: PgDatabase<any, any, any>, input: RecordRedemptionInput): Promise<void>;
}
