import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ARTIST_PROVIDER, type ArtistProvider } from '../../shared/artists/artist-provider';
import { NullArtistProvider } from '../../shared/artists/null-artist.provider';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { DB } from '../../db/db.module';
import {
  events,
  venues,
  ticketTypes,
  eventPerformers,
  discountCodes,
  discountCodeTicketTypes,
  type EventInfoSection,
} from '../../db/schema/catalog';
import { ticketInventory, discountRedemptions } from '../../db/schema/ordering';
import { getConnectStatus } from '../identity/org.service';
import { recordAudit } from '../../shared/audit';
import { enqueueInTx } from '../../shared/queue/outbox';
import { JOB } from '../../shared/queue/queue';
import type {
  CatalogEvent,
  CatalogPerformer,
  CatalogProvider,
  CatalogTicketType,
  CatalogVenue,
  ResolveDiscountInput,
  ResolvedDiscount,
  RecordRedemptionInput,
} from './catalog-provider';

// A Spotify artist link/uri/id → the bare base62 artist id (or null). Accepts
// open.spotify.com/artist/<id>[?...], spotify:artist:<id>, or a raw 22-char id. EMBED-ONLY: the id
// renders the artist's embedded player (auto-plays top tracks) — no Spotify API/credentials.
export function parseSpotifyArtistId(input: string | null | undefined): string | null {
  const raw = input?.trim();
  if (!raw) return null;
  const ID = /^[A-Za-z0-9]{22}$/;
  if (ID.test(raw)) return raw;
  const m = raw.match(/(?:open\.spotify\.com\/(?:[a-z-]+\/)?artist\/|spotify:artist:)([A-Za-z0-9]{22})/);
  return m ? m[1] : null;
}

export interface CreatePerformerDto {
  name?: string; // optional when a Spotify artist is supplied (we fill the name from the API)
  spotify?: string | null; // artist link/uri/id (parsed to spotifyArtistId); omitted ⇒ name-only
  headliner?: boolean;
  sortOrder?: number;
}
export type UpdatePerformerDto = Partial<CreatePerformerDto>;

// Known discovery categories (the Discover chips). Stored as the lowercase key on events.category;
// extend by adding here (no migration — it's a free-text column validated against this set).
export const EVENT_CATEGORIES = [
  'music',
  'comedy',
  'sports',
  'theater',
  'nightlife',
  'arts',
  'food',
  'festival',
  'other',
] as const;
export type EventCategory = (typeof EVENT_CATEGORIES)[number];

const AGE_RESTRICTIONS = ['ALL_AGES', 'AGES_16_PLUS', 'AGES_18_PLUS', 'AGES_21_PLUS'] as const;
export type AgeRestriction = (typeof AGE_RESTRICTIONS)[number];

export interface CreateVenueDto {
  name: string;
  address1?: string | null;
  address2?: string | null;
  city?: string | null;
  region?: string | null;
  postalCode?: string | null;
  country?: string | null; // ISO-3166-1 alpha-2; defaults to US
  latitude?: number | null;
  longitude?: number | null;
  googlePlaceId?: string | null;
  timezone?: string | null;
}
export type UpdateVenueDto = Partial<CreateVenueDto>;

type AnyDb = PgDatabase<any, any, any>;

export interface CreateEventDto {
  title: string;
  subtitle?: string | null; // short tagline
  slug: string;
  description?: string | null;
  imageUrl?: string | null; // cover/poster URL (http[s] only)
  refundPolicy?: string | null;
  infoSections?: EventInfoSection[] | null; // ordered FAQ/info blocks
  category?: string | null; // one of EVENT_CATEGORIES
  ageRestriction?: string | null; // one of AGE_RESTRICTIONS
  venueId?: string | null; // a venue owned by this org
  currency?: string; // ISO-4217; defaults to USD
  doorsAt?: string | null; // ISO timestamp (gates open)
  startsAt?: string | null; // ISO timestamp
  endsAt?: string | null;
  timezone?: string | null; // IANA, e.g. 'America/New_York'
  feeBps?: number | null; // optional per-event fee override (ADR-002)
  feeFlatCents?: number | null;
}

export type UpdateEventDto = Partial<CreateEventDto>;

export interface CreateTicketTypeDto {
  name: string;
  description?: string | null;
  priceCents: number; // INV-5 (minor units); 0 = free/comp
  quantityTotal: number; // authored capacity (seeds inventory at publish)
  maxPerOrder?: number | null;
  sortOrder?: number;
  taxable?: boolean;
}

export type UpdateTicketTypeDto = Partial<CreateTicketTypeDto> & {
  status?: 'ACTIVE' | 'HIDDEN';
};

// ─── Catalog context — the organizer's authoring surface (§4) ─────────────────
// Owns events + ticket types. Every method is tenant-scoped (INV-3): an event/ticket type is
// only ever read or mutated within the organization that owns it. Money is integer cents,
// validated server-side (INV-5). Publishing is where authored capacity becomes live inventory
// (INV-1): it seeds ticket_inventory, the single contended row the checkout saga then drives.
@Injectable()
export class CatalogService implements CatalogProvider {
  // Driver-agnostic (like OrderingService): the DI token provides node-postgres in the app;
  // tests construct `new CatalogService(pglite)`. Both satisfy PgDatabase.
  constructor(
    @Inject(DB) private readonly db: AnyDb,
    // Optional so tests can `new CatalogService(db)`; the app binds the env-gated provider. Falls
    // back to the null provider (manual-only lineup) when Spotify isn't configured.
    @Optional() @Inject(ARTIST_PROVIDER) private readonly artists: ArtistProvider = new NullArtistProvider(),
  ) {}

  // Resolve canonical Spotify artist data for enrichment. Always yields a working Spotify link from
  // the id (even without API creds); image/genres/name come from the API only when configured.
  private async enrichArtist(spotifyArtistId: string | null): Promise<{
    imageUrl: string | null;
    genres: string[] | null;
    spotifyUrl: string | null;
    name: string | null;
  }> {
    if (!spotifyArtistId) return { imageUrl: null, genres: null, spotifyUrl: null, name: null };
    let imageUrl: string | null = null;
    let genres: string[] | null = null;
    let name: string | null = null;
    if (this.artists.isConfigured()) {
      const art = await this.artists.getArtist(spotifyArtistId);
      if (art) {
        imageUrl = art.imageUrl;
        genres = art.genres;
        name = art.name;
      }
    }
    return { imageUrl, genres, spotifyUrl: `https://open.spotify.com/artist/${spotifyArtistId}`, name };
  }

  // Organizer artist search (full-API mode). Returns [] when Spotify isn't configured.
  async searchArtists(query: string): Promise<import('../../shared/artists/artist-provider').ArtistResult[]> {
    return this.artists.searchArtists(query);
  }

  artistsConfigured(): boolean {
    return this.artists.isConfigured();
  }

  // ── CatalogProvider (read seam for other modules, HR-2) ──────────────────────

  async getEvent(eventId: string): Promise<CatalogEvent | null> {
    const [row] = await this.db.select().from(events).where(eq(events.id, eventId));
    return row ?? null;
  }

  async getTicketTypes(eventId: string): Promise<CatalogTicketType[]> {
    return this.db.select().from(ticketTypes).where(eq(ticketTypes.eventId, eventId));
  }

  async listPublishedEvents(opts: {
    limit: number;
    offset: number;
    category?: string | null;
  }): Promise<CatalogEvent[]> {
    const where = opts.category
      ? and(eq(events.status, 'PUBLISHED'), eq(events.category, opts.category))
      : eq(events.status, 'PUBLISHED');
    return this.db
      .select()
      .from(events)
      .where(where)
      .orderBy(asc(events.startsAt))
      .limit(opts.limit)
      .offset(opts.offset);
  }

  async getVenuesByIds(ids: string[]): Promise<CatalogVenue[]> {
    if (ids.length === 0) return [];
    return this.db.select().from(venues).where(inArray(venues.id, ids));
  }

  async getEventBySlug(organizationId: string, slug: string): Promise<CatalogEvent | null> {
    const [row] = await this.db
      .select()
      .from(events)
      .where(and(eq(events.organizationId, organizationId), eq(events.slug, slug)));
    return row ?? null;
  }

  async getTicketTypesForEvents(eventIds: string[]): Promise<CatalogTicketType[]> {
    if (eventIds.length === 0) return [];
    return this.db.select().from(ticketTypes).where(inArray(ticketTypes.eventId, eventIds));
  }

  // Event lineup, ordered headliners-first then by sortOrder (CatalogProvider read seam for the
  // public event page).
  async getPerformers(eventId: string): Promise<CatalogPerformer[]> {
    return this.db
      .select()
      .from(eventPerformers)
      .where(eq(eventPerformers.eventId, eventId))
      .orderBy(sql`${eventPerformers.headliner} desc`, asc(eventPerformers.sortOrder));
  }

  // ── Promo / discount codes (marketing) ───────────────────────────────────────
  // Resolution lives here because catalog owns discount_codes. The reduction is computed
  // SERVER-SIDE (INV-5) from the codes table — never trusted from the client.
  async resolveDiscount(input: ResolveDiscountInput): Promise<ResolvedDiscount | null> {
    const raw = input.code?.trim();
    if (!raw) return null; // no code supplied ⇒ no discount
    const code = raw.toUpperCase();

    const [dc] = await this.db
      .select()
      .from(discountCodes)
      .where(and(eq(discountCodes.organizationId, input.organizationId), eq(discountCodes.code, code)));
    if (!dc) throw new BadRequestException({ code: 'DISCOUNT_UNKNOWN', message: 'unknown discount code' });

    if (dc.eventId !== null && dc.eventId !== input.eventId)
      throw new BadRequestException({ code: 'DISCOUNT_WRONG_EVENT', message: 'code not valid for this event' });
    if (dc.status !== 'ACTIVE')
      throw new BadRequestException({ code: 'DISCOUNT_INACTIVE', message: 'discount code is not active' });

    const now = new Date();
    if (dc.startsAt && now < dc.startsAt)
      throw new BadRequestException({ code: 'DISCOUNT_NOT_STARTED', message: 'discount code is not yet active' });
    if (dc.endsAt && now > dc.endsAt)
      throw new BadRequestException({ code: 'DISCOUNT_EXPIRED', message: 'discount code has expired' });
    if (dc.maxRedemptions !== null && dc.timesRedeemed >= dc.maxRedemptions)
      throw new BadRequestException({ code: 'DISCOUNT_MAXED', message: 'discount code is fully redeemed' });

    if (dc.perBuyerLimit !== null) {
      const [{ used }] = await this.db
        .select({ used: sql<number>`count(*)::int` })
        .from(discountRedemptions)
        .where(
          and(eq(discountRedemptions.discountCodeId, dc.id), eq(discountRedemptions.buyerId, input.buyerId)),
        );
      if (used >= dc.perBuyerLimit)
        throw new BadRequestException({ code: 'DISCOUNT_BUYER_LIMIT', message: 'discount code already used' });
    }

    // Applicability: rows in discount_code_ticket_types restrict the code to those tiers;
    // no rows ⇒ applies to all lines.
    const scoped = await this.db
      .select({ ticketTypeId: discountCodeTicketTypes.ticketTypeId })
      .from(discountCodeTicketTypes)
      .where(eq(discountCodeTicketTypes.discountCodeId, dc.id));
    const allowed = scoped.length ? new Set(scoped.map((r) => r.ticketTypeId)) : null;

    const applicableSubtotal = input.lines
      .filter((l) => allowed === null || allowed.has(l.ticketTypeId))
      .reduce((sum, l) => sum + l.qty * l.unitPriceCents, 0);
    if (applicableSubtotal <= 0)
      throw new BadRequestException({
        code: 'DISCOUNT_NOT_APPLICABLE',
        message: 'discount code does not apply to the selected tickets',
      });

    const amountCents =
      dc.type === 'PERCENT'
        ? Math.min(applicableSubtotal, Math.round((applicableSubtotal * dc.value) / 10000))
        : Math.min(applicableSubtotal, dc.value); // FIXED, capped at the applicable subtotal
    return { discountCodeId: dc.id, amountCents };
  }

  async recordRedemption(tx: AnyDb, input: RecordRedemptionInput): Promise<void> {
    // Atomic cap guard (race-safe like inventory): increment only while under the limit. A 0-row
    // result means a concurrent order just took the last redemption — throw to roll the order back.
    const claimed = await tx
      .update(discountCodes)
      .set({ timesRedeemed: sql`${discountCodes.timesRedeemed} + 1` })
      .where(
        and(
          eq(discountCodes.id, input.discountCodeId),
          sql`(${discountCodes.maxRedemptions} IS NULL OR ${discountCodes.timesRedeemed} < ${discountCodes.maxRedemptions})`,
        ),
      )
      .returning({ id: discountCodes.id });
    if (claimed.length === 0)
      throw new ConflictException({ code: 'DISCOUNT_MAXED', message: 'discount code is fully redeemed' });

    await tx.insert(discountRedemptions).values({
      discountCodeId: input.discountCodeId,
      orderId: input.orderId,
      buyerId: input.buyerId,
      amountCents: input.amountCents,
    });
  }

  // ── Authoring (organizer-facing; the controller enforces RBAC, this enforces tenancy) ──

  async listEvents(orgId: string): Promise<CatalogEvent[]> {
    return this.db.select().from(events).where(eq(events.organizationId, orgId));
  }

  // Per-event inventory rollup for the organizer Events table: authored capacity (Σ quantityTotal)
  // plus live sold/held from ticket_inventory (seeded at publish — drafts have none yet, so they
  // report sold/held 0). Org-scoped (INV-3). `available` is derived (total − sold − held), per the
  // ticket_inventory contract — never stored.
  async listEventSummaries(
    orgId: string,
  ): Promise<{ eventId: string; capacity: number; sold: number; held: number; available: number }[]> {
    const evs = await this.db
      .select({ id: events.id })
      .from(events)
      .where(eq(events.organizationId, orgId));
    if (evs.length === 0) return [];

    const tts = await this.db
      .select({ id: ticketTypes.id, eventId: ticketTypes.eventId, quantityTotal: ticketTypes.quantityTotal })
      .from(ticketTypes)
      .where(inArray(ticketTypes.eventId, evs.map((e) => e.id)));

    const invRows = tts.length
      ? await this.db
          .select()
          .from(ticketInventory)
          .where(inArray(ticketInventory.ticketTypeId, tts.map((t) => t.id)))
      : [];
    const invByType = new Map(invRows.map((r) => [r.ticketTypeId, r]));

    const agg = new Map(evs.map((e) => [e.id, { capacity: 0, sold: 0, held: 0 }]));
    for (const t of tts) {
      const a = agg.get(t.eventId)!;
      a.capacity += t.quantityTotal;
      const inv = invByType.get(t.id);
      if (inv) {
        a.sold += inv.sold;
        a.held += inv.held;
      }
    }

    return evs.map((e) => {
      const a = agg.get(e.id)!;
      return { eventId: e.id, capacity: a.capacity, sold: a.sold, held: a.held, available: a.capacity - a.sold - a.held };
    });
  }

  // Event + its ticket types, scoped to the owning org. 404 if it isn't this org's event (INV-3).
  // Each ticket type carries its live inventory (sold/held/available) for the organizer ledger; a
  // draft type with no seeded inventory reports its authored capacity with sold/held 0.
  async getEventDetail(
    orgId: string,
    eventId: string,
  ): Promise<{
    event: CatalogEvent;
    ticketTypes: (CatalogTicketType & {
      inventory: { total: number; sold: number; held: number; available: number };
    })[];
    performers: CatalogPerformer[];
  }> {
    const event = await this.loadOwnedEvent(this.db, orgId, eventId);
    const types = await this.db
      .select()
      .from(ticketTypes)
      .where(eq(ticketTypes.eventId, eventId));

    const invRows = types.length
      ? await this.db
          .select()
          .from(ticketInventory)
          .where(inArray(ticketInventory.ticketTypeId, types.map((t) => t.id)))
      : [];
    const invByType = new Map(invRows.map((r) => [r.ticketTypeId, r]));

    const enriched = types.map((t) => {
      const inv = invByType.get(t.id);
      const total = inv?.total ?? t.quantityTotal;
      const sold = inv?.sold ?? 0;
      const held = inv?.held ?? 0;
      return { ...t, inventory: { total, sold, held, available: total - sold - held } };
    });
    const performers = await this.getPerformers(eventId);
    return { event, ticketTypes: enriched, performers };
  }

  // ── Lineup / performers (org-scoped authoring; the controller enforces RBAC) ──────────────────
  async addPerformer(orgId: string, eventId: string, dto: CreatePerformerDto): Promise<CatalogPerformer> {
    await this.loadOwnedEvent(this.db, orgId, eventId); // INV-3: event belongs to org
    const spotifyArtistId = parseSpotifyArtistId(dto.spotify);
    const art = await this.enrichArtist(spotifyArtistId);
    const name = (dto.name?.trim() || art.name || '').trim();
    if (!name) throw new BadRequestException('name is required');
    const [row] = await this.db
      .insert(eventPerformers)
      .values({
        eventId,
        organizationId: orgId,
        name,
        spotifyArtistId,
        imageUrl: art.imageUrl,
        genres: art.genres,
        spotifyUrl: art.spotifyUrl,
        headliner: dto.headliner ?? false,
        sortOrder: Number.isFinite(dto.sortOrder as number) ? (dto.sortOrder as number) : 0,
      })
      .returning();
    return row;
  }

  async updatePerformer(
    orgId: string,
    eventId: string,
    performerId: string,
    dto: UpdatePerformerDto,
  ): Promise<CatalogPerformer> {
    await this.loadOwnedEvent(this.db, orgId, eventId);
    const patch: Partial<typeof eventPerformers.$inferInsert> = {};
    if (dto.name !== undefined) patch.name = req(dto.name, 'name');
    if (dto.spotify !== undefined) {
      const id = parseSpotifyArtistId(dto.spotify);
      patch.spotifyArtistId = id;
      const art = await this.enrichArtist(id); // re-fetch image/genres/url for the new artist
      patch.imageUrl = art.imageUrl;
      patch.genres = art.genres;
      patch.spotifyUrl = art.spotifyUrl;
      if (dto.name === undefined && art.name) patch.name = art.name;
    }
    if (dto.headliner !== undefined) patch.headliner = !!dto.headliner;
    if (dto.sortOrder !== undefined) patch.sortOrder = Number(dto.sortOrder) || 0;
    if (Object.keys(patch).length === 0) throw new BadRequestException('no fields to update');

    const [row] = await this.db
      .update(eventPerformers)
      .set(patch)
      .where(and(eq(eventPerformers.id, performerId), eq(eventPerformers.eventId, eventId)))
      .returning();
    if (!row) throw new NotFoundException('performer not found');
    return row;
  }

  async removePerformer(orgId: string, eventId: string, performerId: string): Promise<void> {
    await this.loadOwnedEvent(this.db, orgId, eventId);
    await this.db
      .delete(eventPerformers)
      .where(and(eq(eventPerformers.id, performerId), eq(eventPerformers.eventId, eventId)));
  }

  // ── Venues (org-scoped authoring; reused across an org's events) ─────────────
  async listVenues(orgId: string): Promise<CatalogVenue[]> {
    return this.db
      .select()
      .from(venues)
      .where(eq(venues.organizationId, orgId))
      .orderBy(asc(venues.name));
  }

  async createVenue(orgId: string, dto: CreateVenueDto): Promise<CatalogVenue> {
    const [row] = await this.db
      .insert(venues)
      .values({ organizationId: orgId, name: req(dto.name, 'name'), ...venueValues(dto) })
      .returning();
    return row;
  }

  async updateVenue(orgId: string, venueId: string, dto: UpdateVenueDto): Promise<CatalogVenue> {
    const existing = await this.db
      .select({ id: venues.id })
      .from(venues)
      .where(and(eq(venues.organizationId, orgId), eq(venues.id, venueId)))
      .limit(1);
    if (!existing.length) throw new NotFoundException('venue not found');

    const patch: Partial<VenueInsert> = venueValues(dto);
    if (dto.name !== undefined) patch.name = req(dto.name, 'name');
    if (Object.keys(patch).length === 0) throw new BadRequestException('no fields to update');

    const [row] = await this.db
      .update(venues)
      .set(patch)
      .where(and(eq(venues.organizationId, orgId), eq(venues.id, venueId)))
      .returning();
    return row;
  }

  // Validate an event's venueId belongs to the same org (INV-3). NULL/empty ⇒ no venue.
  private async resolveVenueId(orgId: string, venueId: string | null | undefined): Promise<string | null> {
    if (venueId == null || venueId === '') return null;
    const [row] = await this.db
      .select({ id: venues.id })
      .from(venues)
      .where(and(eq(venues.organizationId, orgId), eq(venues.id, venueId)))
      .limit(1);
    if (!row) throw new BadRequestException('venueId does not belong to this organization');
    return row.id;
  }

  async createEvent(orgId: string, dto: CreateEventDto): Promise<CatalogEvent> {
    const title = req(dto.title, 'title');
    const slug = normalizeSlug(req(dto.slug, 'slug'));
    const currency = normalizeCurrency(dto.currency);
    const venueId = await this.resolveVenueId(orgId, dto.venueId);

    // Friendly pre-check; the (org, slug) unique index is the real guard against a race.
    const clash = await this.db
      .select({ id: events.id })
      .from(events)
      .where(and(eq(events.organizationId, orgId), eq(events.slug, slug)))
      .limit(1);
    if (clash.length) throw new ConflictException(`event slug "${slug}" is already used in this org`);

    const [row] = await this.db
      .insert(events)
      .values({
        organizationId: orgId,
        title,
        subtitle: emptyToNull(dto.subtitle),
        slug,
        description: dto.description ?? null,
        imageUrl: normalizeImageUrl(dto.imageUrl),
        refundPolicy: emptyToNull(dto.refundPolicy),
        infoSections: normalizeInfoSections(dto.infoSections),
        category: normalizeCategory(dto.category),
        ageRestriction: normalizeAge(dto.ageRestriction),
        venueId,
        currency,
        doorsAt: parseTs(dto.doorsAt, 'doorsAt'),
        startsAt: parseTs(dto.startsAt, 'startsAt'),
        endsAt: parseTs(dto.endsAt, 'endsAt'),
        timezone: dto.timezone ?? null,
        feeBps: dto.feeBps ?? null,
        feeFlatCents: dto.feeFlatCents ?? null,
      })
      .returning();
    return row;
  }

  async updateEvent(orgId: string, eventId: string, dto: UpdateEventDto): Promise<CatalogEvent> {
    await this.loadOwnedEvent(this.db, orgId, eventId);

    const patch: Record<string, unknown> = {};
    if (dto.title !== undefined) patch.title = req(dto.title, 'title');
    if (dto.subtitle !== undefined) patch.subtitle = emptyToNull(dto.subtitle);
    if (dto.slug !== undefined) patch.slug = normalizeSlug(req(dto.slug, 'slug'));
    if (dto.description !== undefined) patch.description = dto.description ?? null;
    if (dto.imageUrl !== undefined) patch.imageUrl = normalizeImageUrl(dto.imageUrl);
    if (dto.refundPolicy !== undefined) patch.refundPolicy = emptyToNull(dto.refundPolicy);
    if (dto.infoSections !== undefined) patch.infoSections = normalizeInfoSections(dto.infoSections);
    if (dto.category !== undefined) patch.category = normalizeCategory(dto.category);
    if (dto.ageRestriction !== undefined) patch.ageRestriction = normalizeAge(dto.ageRestriction);
    if (dto.venueId !== undefined) patch.venueId = await this.resolveVenueId(orgId, dto.venueId);
    if (dto.currency !== undefined) patch.currency = normalizeCurrency(dto.currency);
    if (dto.doorsAt !== undefined) patch.doorsAt = parseTs(dto.doorsAt, 'doorsAt');
    if (dto.startsAt !== undefined) patch.startsAt = parseTs(dto.startsAt, 'startsAt');
    if (dto.endsAt !== undefined) patch.endsAt = parseTs(dto.endsAt, 'endsAt');
    if (dto.timezone !== undefined) patch.timezone = dto.timezone ?? null;
    if (dto.feeBps !== undefined) patch.feeBps = dto.feeBps ?? null;
    if (dto.feeFlatCents !== undefined) patch.feeFlatCents = dto.feeFlatCents ?? null;
    if (Object.keys(patch).length === 0) throw new BadRequestException('no fields to update');

    try {
      const [row] = await this.db
        .update(events)
        .set(patch)
        .where(and(eq(events.organizationId, orgId), eq(events.id, eventId)))
        .returning();
      return row;
    } catch {
      throw new ConflictException(`event slug is already used in this org`);
    }
  }

  async createTicketType(
    orgId: string,
    eventId: string,
    dto: CreateTicketTypeDto,
  ): Promise<CatalogTicketType> {
    const event = await this.loadOwnedEvent(this.db, orgId, eventId);
    const values = this.validateTicketType(dto, event.currency);

    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(ticketTypes)
        .values({
          eventId,
          organizationId: orgId,
          name: values.name!,
          description: dto.description ?? null,
          priceCents: values.priceCents!,
          currency: event.currency,
          quantityTotal: values.quantityTotal!,
          maxPerOrder: dto.maxPerOrder ?? null,
          sortOrder: dto.sortOrder ?? 0,
          taxable: dto.taxable ?? true,
        })
        .returning();

      // If the event is already live, the new tier must be sellable immediately — seed its
      // inventory now (INV-1). On a DRAFT event, publish() seeds it later.
      if (event.status === 'PUBLISHED') {
        await tx
          .insert(ticketInventory)
          .values({ ticketTypeId: row.id, total: row.quantityTotal, sold: 0, held: 0 })
          .onConflictDoNothing({ target: ticketInventory.ticketTypeId });
      }
      return row;
    });
  }

  async updateTicketType(
    orgId: string,
    eventId: string,
    ticketTypeId: string,
    dto: UpdateTicketTypeDto,
  ): Promise<CatalogTicketType> {
    await this.loadOwnedEvent(this.db, orgId, eventId);
    const [existing] = await this.db
      .select()
      .from(ticketTypes)
      .where(and(eq(ticketTypes.id, ticketTypeId), eq(ticketTypes.eventId, eventId)));
    if (!existing) throw new NotFoundException('ticket type not found');

    const patch: Record<string, unknown> = {};
    if (dto.name !== undefined) patch.name = req(dto.name, 'name');
    if (dto.description !== undefined) patch.description = dto.description ?? null;
    if (dto.priceCents !== undefined) patch.priceCents = money(dto.priceCents, 'priceCents');
    if (dto.maxPerOrder !== undefined) patch.maxPerOrder = optPositive(dto.maxPerOrder, 'maxPerOrder');
    if (dto.sortOrder !== undefined) patch.sortOrder = intOrThrow(dto.sortOrder, 'sortOrder');
    if (dto.taxable !== undefined) patch.taxable = !!dto.taxable;
    if (dto.status !== undefined) patch.status = dto.status;
    if (dto.quantityTotal !== undefined) patch.quantityTotal = capacity(dto.quantityTotal);

    return this.db.transaction(async (tx) => {
      // A capacity change on a live tier must flow to the contended inventory row — but never
      // below what's already committed (sold + held), or we'd violate the no-oversell CHECK.
      if (dto.quantityTotal !== undefined) {
        const [inv] = await tx
          .select()
          .from(ticketInventory)
          .where(eq(ticketInventory.ticketTypeId, ticketTypeId));
        if (inv) {
          if (patch.quantityTotal as number < inv.sold + inv.held) {
            throw new BadRequestException(
              `capacity ${patch.quantityTotal} is below tickets already sold/held (${inv.sold + inv.held})`,
            );
          }
          await tx
            .update(ticketInventory)
            .set({ total: patch.quantityTotal as number })
            .where(eq(ticketInventory.ticketTypeId, ticketTypeId));
        }
      }

      if (Object.keys(patch).length === 0) throw new BadRequestException('no fields to update');
      const [row] = await tx
        .update(ticketTypes)
        .set(patch)
        .where(eq(ticketTypes.id, ticketTypeId))
        .returning();
      return row;
    });
  }

  // DRAFT → PUBLISHED. Seeds ticket_inventory from each tier's authored capacity (INV-1) and
  // makes the event sellable. Idempotent: re-publishing a live event just back-fills any missing
  // inventory rows. Preconditions ensure a buyable, well-formed event.
  async publishEvent(orgId: string, eventId: string): Promise<CatalogEvent> {
    const event = await this.loadOwnedEvent(this.db, orgId, eventId);
    if (event.status === 'CANCELLED' || event.status === 'COMPLETED') {
      throw new BadRequestException(`cannot publish a ${event.status.toLowerCase()} event`);
    }

    // Money-safety gate (Phase 5): an org may not put an event on sale until Stripe Connect has
    // cleared its account (charges_enabled). Otherwise buyer funds can't be routed/settled to the
    // organizer. Read via identity's seam (HR-2). Onboarding: POST /orgs/:orgId/connect/onboarding-link.
    const connect = await getConnectStatus(this.db, orgId);
    if (connect?.suspended) {
      // Platform-admin suspension (Phase 6, ADR-012) — a suspended org may not put events on sale.
      throw new ForbiddenException('org.suspended');
    }
    if (!connect?.chargesEnabled) {
      throw new ForbiddenException('org.charges_not_enabled');
    }

    const types = await this.db
      .select()
      .from(ticketTypes)
      .where(eq(ticketTypes.eventId, eventId));
    const sellable = types.filter((t) => t.status === 'ACTIVE');
    if (sellable.length === 0)
      throw new BadRequestException('event needs at least one active ticket type to publish');
    if (!event.startsAt) throw new BadRequestException('event needs a start time to publish');
    if (!event.timezone) throw new BadRequestException('event needs a timezone to publish');

    return this.db.transaction(async (tx) => {
      for (const t of types) {
        await tx
          .insert(ticketInventory)
          .values({ ticketTypeId: t.id, total: t.quantityTotal, sold: 0, held: 0 })
          .onConflictDoNothing({ target: ticketInventory.ticketTypeId });
      }
      const [row] = await tx
        .update(events)
        .set({ status: 'PUBLISHED' })
        .where(eq(events.id, eventId))
        .returning();
      return row;
    });
  }

  // Cancel an event (Phase 5). Marks it CANCELLED (blocking new sales — createHold gates on
  // PUBLISHED) and enqueues the bulk buyer-refund job transactionally (HR-6): the worker fully
  // refunds every paid order and revokes its tickets. Idempotent — re-cancelling is a no-op.
  // Privileged + money-affecting, so it's written to the audit log (INV-9).
  async cancelEvent(
    orgId: string,
    eventId: string,
    actorUserId: string,
    ip?: string | null,
  ): Promise<CatalogEvent> {
    const event = await this.loadOwnedEvent(this.db, orgId, eventId);
    if (event.status === 'CANCELLED') return event; // idempotent — refunds already enqueued
    if (event.status === 'COMPLETED') throw new BadRequestException('cannot cancel a completed event');

    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(events)
        .set({ status: 'CANCELLED' })
        .where(eq(events.id, eventId))
        .returning();
      await recordAudit(tx, {
        action: 'event.cancel',
        actorUserId,
        targetType: 'event',
        targetId: eventId,
        organizationId: orgId,
        metadata: { title: event.title, previousStatus: event.status },
        ip: ip ?? null,
      });
      await enqueueInTx(tx, JOB.CANCEL_EVENT_REFUNDS, { eventId, organizationId: orgId, actorUserId });
      return row;
    });
  }

  // Tenant-scoping helper (INV-3): fetch an event and assert it belongs to `orgId`. The RBAC
  // guard proves the caller has rights IN orgId; this proves the target resource is IN orgId too.
  private async loadOwnedEvent(db: AnyDb, orgId: string, eventId: string): Promise<CatalogEvent> {
    const [event] = await db
      .select()
      .from(events)
      .where(and(eq(events.id, eventId), eq(events.organizationId, orgId)));
    if (!event) throw new NotFoundException('event not found');
    return event;
  }

  private validateTicketType(dto: CreateTicketTypeDto, currency: string) {
    return {
      name: req(dto.name, 'name'),
      priceCents: money(dto.priceCents, 'priceCents'),
      quantityTotal: capacity(dto.quantityTotal),
      currency,
    };
  }
}

// ── validation helpers (server-side; never trust the client — INV-5) ──────────

function req(v: string | undefined, field: string): string {
  if (typeof v !== 'string' || v.trim() === '') throw new BadRequestException(`${field} is required`);
  return v.trim();
}

function intOrThrow(v: unknown, field: string): number {
  if (!Number.isInteger(v)) throw new BadRequestException(`${field} must be an integer`);
  return v as number;
}

function money(v: unknown, field: string): number {
  const n = intOrThrow(v, field);
  if (n < 0) throw new BadRequestException(`${field} must be ≥ 0`);
  return n;
}

function capacity(v: unknown): number {
  const n = intOrThrow(v, 'quantityTotal');
  if (n < 1) throw new BadRequestException('quantityTotal must be ≥ 1');
  return n;
}

function optPositive(v: number | null, field: string): number | null {
  if (v == null) return null;
  const n = intOrThrow(v, field);
  if (n < 1) throw new BadRequestException(`${field} must be ≥ 1`);
  return n;
}

function normalizeSlug(slug: string): string {
  const s = slug.trim().toLowerCase();
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s))
    throw new BadRequestException('slug must be lowercase alphanumeric with single hyphens');
  return s;
}

function normalizeCurrency(currency: string | undefined): string {
  const c = (currency ?? 'USD').toUpperCase();
  if (!/^[A-Z]{3}$/.test(c)) throw new BadRequestException('currency must be a 3-letter ISO code');
  return c;
}

// Event cover/poster URL. NULL/empty ⇒ stored NULL (buyer UI shows a placeholder). Only http(s)
// is accepted — the value is rendered into an <img src> on the public page, so reject other
// schemes (javascript:, data:, …) to keep the buyer surface safe.
function normalizeImageUrl(v: string | null | undefined): string | null {
  if (v == null) return null;
  const s = v.trim();
  if (s === '') return null;
  if (s.length > 2048) throw new BadRequestException('imageUrl is too long');
  let parsed: URL;
  try {
    parsed = new URL(s);
  } catch {
    throw new BadRequestException('imageUrl must be a valid URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
    throw new BadRequestException('imageUrl must be an http(s) URL');
  return s;
}

function emptyToNull(v: string | null | undefined): string | null {
  if (v == null) return null;
  const s = v.trim();
  return s === '' ? null : s;
}

const MAX_INFO_SECTIONS = 30;
const MAX_HEADING = 200;
const MAX_BODY = 5000;

// Ordered FAQ/info blocks. Trims, drops fully-empty rows, and bounds count/length. Each row must
// be { heading, body } strings — rejects anything malformed so only clean data reaches the column.
function normalizeInfoSections(v: EventInfoSection[] | null | undefined): EventInfoSection[] {
  if (v == null) return [];
  if (!Array.isArray(v)) throw new BadRequestException('infoSections must be an array');
  if (v.length > MAX_INFO_SECTIONS)
    throw new BadRequestException(`infoSections is limited to ${MAX_INFO_SECTIONS} entries`);
  const out: EventInfoSection[] = [];
  for (const s of v) {
    if (typeof s !== 'object' || s === null)
      throw new BadRequestException('each info section must be an object');
    const heading = typeof s.heading === 'string' ? s.heading.trim() : '';
    const body = typeof s.body === 'string' ? s.body.trim() : '';
    if (heading === '' && body === '') continue; // drop blank rows
    if (heading.length > MAX_HEADING) throw new BadRequestException('info section heading is too long');
    if (body.length > MAX_BODY) throw new BadRequestException('info section body is too long');
    out.push({ heading, body });
  }
  return out;
}

function normalizeCategory(v: string | null | undefined): string | null {
  if (v == null || v.trim() === '') return null;
  const c = v.trim().toLowerCase();
  if (!(EVENT_CATEGORIES as readonly string[]).includes(c))
    throw new BadRequestException(`category must be one of: ${EVENT_CATEGORIES.join(', ')}`);
  return c;
}

function normalizeAge(v: string | null | undefined): AgeRestriction | null {
  if (v == null || v.trim() === '') return null;
  const a = v.trim().toUpperCase();
  if (!(AGE_RESTRICTIONS as readonly string[]).includes(a))
    throw new BadRequestException(`ageRestriction must be one of: ${AGE_RESTRICTIONS.join(', ')}`);
  return a as AgeRestriction;
}

function normalizeCountry(v: string | null | undefined): string {
  const s = (v ?? '').trim().toUpperCase();
  if (s === '') return 'US';
  if (!/^[A-Z]{2}$/.test(s)) throw new BadRequestException('country must be a 2-letter ISO code');
  return s;
}

function normalizeCoord(v: number | null | undefined, field: string, max: number): number | null {
  if (v == null) return null;
  if (typeof v !== 'number' || Number.isNaN(v) || v < -max || v > max)
    throw new BadRequestException(`${field} is out of range`);
  return v;
}

// Builds a venues column patch from a (partial) DTO — only keys present in the DTO are included,
// so it serves both create and partial update. `name` is handled by the callers (it's required).
type VenueInsert = typeof venues.$inferInsert;
function venueValues(dto: Partial<CreateVenueDto>): Partial<VenueInsert> {
  const v: Partial<VenueInsert> = {};
  if (dto.address1 !== undefined) v.address1 = emptyToNull(dto.address1);
  if (dto.address2 !== undefined) v.address2 = emptyToNull(dto.address2);
  if (dto.city !== undefined) v.city = emptyToNull(dto.city);
  if (dto.region !== undefined) v.region = emptyToNull(dto.region);
  if (dto.postalCode !== undefined) v.postalCode = emptyToNull(dto.postalCode);
  if (dto.country !== undefined) v.country = normalizeCountry(dto.country);
  if (dto.latitude !== undefined) v.latitude = normalizeCoord(dto.latitude, 'latitude', 90);
  if (dto.longitude !== undefined) v.longitude = normalizeCoord(dto.longitude, 'longitude', 180);
  if (dto.googlePlaceId !== undefined) v.googlePlaceId = emptyToNull(dto.googlePlaceId);
  if (dto.timezone !== undefined) v.timezone = emptyToNull(dto.timezone);
  return v;
}

function parseTs(v: string | null | undefined, field: string): Date | null {
  if (v == null) return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new BadRequestException(`${field} must be a valid timestamp`);
  return d;
}
