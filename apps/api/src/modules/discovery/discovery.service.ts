import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { DB } from '../../db/db.module';
import { CATALOG_PROVIDER, type CatalogProvider, type CatalogVenue } from '../catalog/catalog-provider';
import type { EventInfoSection } from '../../db/schema/catalog';
import {
  getPublicOrganizationBySlug,
  getPublicOrganizationsByIds,
} from '../identity/org.service';
import { getAvailability } from '../ordering/inventory';

type AnyDb = PgDatabase<any, any, any>;

const MAX_PAGE = 100;
const DEFAULT_PAGE = 20;

export interface VenueRef {
  id: string;
  name: string;
  address1: string | null;
  address2: string | null;
  city: string | null;
  region: string | null;
  postalCode: string | null;
  country: string;
  latitude: number | null;
  longitude: number | null;
}

export interface EventCard {
  id: string;
  title: string;
  subtitle: string | null;
  slug: string;
  description: string | null;
  imageUrl: string | null;
  category: string | null;
  startsAt: Date | null;
  endsAt: Date | null;
  timezone: string | null;
  currency: string;
  organization: { name: string; slug: string };
  venue: VenueRef | null;
  priceFromCents: number | null; // cheapest active tier; null if none
}

export interface EventPageTicketType {
  id: string;
  name: string;
  description: string | null;
  priceCents: number;
  currency: string;
  maxPerOrder: number | null;
  available: number;
  soldOut: boolean;
}

export interface EventPagePerformer {
  id: string;
  name: string;
  spotifyArtistId: string | null; // drives the embedded Spotify player; null ⇒ name only
  imageUrl: string | null; // hotlinked Spotify image (full-API mode)
  genres: string[];
  spotifyUrl: string | null;
  headliner: boolean;
}

export interface EventPage {
  id: string;
  title: string;
  subtitle: string | null;
  slug: string;
  description: string | null;
  imageUrl: string | null;
  refundPolicy: string | null;
  infoSections: EventInfoSection[];
  category: string | null;
  ageRestriction: string | null;
  doorsAt: Date | null;
  startsAt: Date | null;
  endsAt: Date | null;
  timezone: string | null;
  currency: string;
  organization: { name: string; slug: string };
  venue: VenueRef | null;
  ticketTypes: EventPageTicketType[];
  performers: EventPagePerformer[];
}

// ─── Discovery context (§4) ───────────────────────────────────────────────────
// Public, read-optimized projection over catalog + identity + ordering — the buyer-facing
// marketplace listing and event pages (SEO). Read-only and tenant-PUBLIC: it surfaces only
// PUBLISHED events and ACTIVE (non-hidden) ticket types. It owns no tables; it composes the
// other contexts' public read seams (HR-2), so it stays a clean extraction candidate (ADR-001).
@Injectable()
export class DiscoveryService {
  constructor(
    @Inject(DB) private readonly db: AnyDb,
    @Inject(CATALOG_PROVIDER) private readonly catalog: CatalogProvider,
  ) {}

  // The marketplace listing — published events, soonest first, with org + venue + "from" price.
  async listEvents(params: {
    limit?: number;
    offset?: number;
    category?: string | null;
  }): Promise<EventCard[]> {
    const limit = clamp(params.limit ?? DEFAULT_PAGE, 1, MAX_PAGE);
    const offset = Math.max(0, params.offset ?? 0);

    const events = await this.catalog.listPublishedEvents({ limit, offset, category: params.category });
    if (events.length === 0) return [];

    const orgs = await getPublicOrganizationsByIds(
      this.db,
      unique(events.map((e) => e.organizationId)),
    );
    const orgById = new Map(orgs.map((o) => [o.id, o]));

    // Batched (no N+1): venues for any event that has one.
    const venues = await this.catalog.getVenuesByIds(
      unique(events.map((e) => e.venueId).filter((v): v is string => v !== null)),
    );
    const venueById = new Map(venues.map((v) => [v.id, v]));

    // Batched (no N+1): cheapest active tier per event.
    const types = await this.catalog.getTicketTypesForEvents(events.map((e) => e.id));
    const priceFromByEvent = new Map<string, number>();
    for (const t of types) {
      if (t.status !== 'ACTIVE') continue;
      const cur = priceFromByEvent.get(t.eventId);
      if (cur === undefined || t.priceCents < cur) priceFromByEvent.set(t.eventId, t.priceCents);
    }

    return events.map((e) => {
      const org = orgById.get(e.organizationId);
      return {
        id: e.id,
        title: e.title,
        subtitle: e.subtitle,
        slug: e.slug,
        description: e.description,
        imageUrl: e.imageUrl,
        category: e.category,
        startsAt: e.startsAt,
        endsAt: e.endsAt,
        timezone: e.timezone,
        currency: e.currency,
        organization: { name: org?.name ?? '', slug: org?.slug ?? '' },
        venue: e.venueId ? toVenueRef(venueById.get(e.venueId)) : null,
        priceFromCents: priceFromByEvent.get(e.id) ?? null,
      };
    });
  }

  // The public event page (/e/:orgSlug/:eventSlug) with live availability per tier.
  async getEventPage(orgSlug: string, eventSlug: string): Promise<EventPage> {
    const org = await getPublicOrganizationBySlug(this.db, orgSlug);
    if (!org) throw new NotFoundException('event not found');

    const event = await this.catalog.getEventBySlug(org.id, eventSlug);
    // Don't leak existence of DRAFT/CANCELLED events — treat anything not published as absent.
    if (!event || event.status !== 'PUBLISHED') throw new NotFoundException('event not found');

    const types = (await this.catalog.getTicketTypes(event.id))
      .filter((t) => t.status === 'ACTIVE')
      .sort((a, b) => a.sortOrder - b.sortOrder);
    const avail = await getAvailability(this.db, types.map((t) => t.id));
    const venue = event.venueId ? (await this.catalog.getVenuesByIds([event.venueId]))[0] : undefined;
    const performers = await this.catalog.getPerformers(event.id);

    return {
      id: event.id,
      title: event.title,
      subtitle: event.subtitle,
      slug: event.slug,
      description: event.description,
      imageUrl: event.imageUrl,
      refundPolicy: event.refundPolicy,
      infoSections: event.infoSections,
      category: event.category,
      ageRestriction: event.ageRestriction,
      doorsAt: event.doorsAt,
      startsAt: event.startsAt,
      endsAt: event.endsAt,
      timezone: event.timezone,
      currency: event.currency,
      organization: { name: org.name, slug: org.slug },
      venue: toVenueRef(venue),
      ticketTypes: types.map((t) => {
        const available = avail.get(t.id)?.available ?? 0;
        return {
          id: t.id,
          name: t.name,
          description: t.description,
          priceCents: t.priceCents,
          currency: t.currency,
          maxPerOrder: t.maxPerOrder,
          available,
          soldOut: available <= 0,
        };
      }),
      performers: performers.map((p) => ({
        id: p.id,
        name: p.name,
        spotifyArtistId: p.spotifyArtistId,
        imageUrl: p.imageUrl,
        genres: p.genres ?? [],
        spotifyUrl: p.spotifyUrl,
        headliner: p.headliner,
      })),
    };
  }
}

function toVenueRef(v: CatalogVenue | undefined): VenueRef | null {
  if (!v) return null;
  return {
    id: v.id,
    name: v.name,
    address1: v.address1,
    address2: v.address2,
    city: v.city,
    region: v.region,
    postalCode: v.postalCode,
    country: v.country,
    latitude: v.latitude,
    longitude: v.longitude,
  };
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, Math.trunc(n)));
}

function unique(xs: string[]): string[] {
  return [...new Set(xs)];
}
