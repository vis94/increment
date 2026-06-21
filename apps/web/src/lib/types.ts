// Shapes returned by the discovery API (apps/api discovery module). Duplicated here for now;
// promoting these to packages/contracts (shared DTOs) is the planned follow-up once the
// surface settles.

export interface Venue {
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
  googlePlaceId?: string | null;
}

export type AgeRestriction = 'ALL_AGES' | 'AGES_16_PLUS' | 'AGES_18_PLUS' | 'AGES_21_PLUS';

export interface EventInfoSection {
  heading: string;
  body: string;
}

export interface EventCard {
  id: string;
  title: string;
  subtitle: string | null;
  slug: string;
  description: string | null;
  imageUrl: string | null;
  category: string | null;
  startsAt: string | null;
  endsAt: string | null;
  timezone: string | null;
  currency: string;
  organization: { name: string; slug: string };
  venue: Venue | null;
  priceFromCents: number | null;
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
  spotifyArtistId: string | null;
  imageUrl: string | null;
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
  ageRestriction: AgeRestriction | null;
  doorsAt: string | null;
  startsAt: string | null;
  endsAt: string | null;
  timezone: string | null;
  currency: string;
  organization: { name: string; slug: string };
  venue: Venue | null;
  ticketTypes: EventPageTicketType[];
  performers: EventPagePerformer[];
}

// ── Organizer dashboard (authenticated catalog API) ──────────────────────────
export interface Org {
  id: string;
  name: string;
  slug: string;
}

export interface Me {
  userId: string;
  email: string;
  isPlatformAdmin: boolean;
  organizations: Org[];
}

export type EventStatus = 'DRAFT' | 'PUBLISHED' | 'CANCELLED' | 'COMPLETED';

// ── Registered-attendee account (buyer self-service, §4.2) ───────────────────
export interface MyOrder {
  id: string;
  eventId: string;
  eventTitle: string | null;
  eventStartsAt: string | null;
  status: string;
  currency: string;
  subtotalCents: number;
  taxCents: number;
  feeCents: number;
  amountCents: number;
  refundedCents: number;
  createdAt: string | null;
}

export interface MyTicket {
  id: string;
  eventId: string;
  eventTitle: string | null;
  eventStartsAt: string | null;
  ticketTypeName: string | null;
  status: string;
  qrDataUrl: string | null;
}

export type Gender = 'FEMALE' | 'MALE' | 'NONBINARY' | 'OTHER' | 'PREFER_NOT_TO_SAY';

export const GENDER_OPTIONS: { value: Gender; label: string }[] = [
  { value: 'FEMALE', label: 'Female' },
  { value: 'MALE', label: 'Male' },
  { value: 'NONBINARY', label: 'Non-binary' },
  { value: 'OTHER', label: 'Other' },
  { value: 'PREFER_NOT_TO_SAY', label: 'Prefer not to say' },
];

export interface UserProfile {
  userId: string;
  email: string;
  name: string | null;
  phone: string | null;
  dateOfBirth: string | null; // YYYY-MM-DD
  gender: Gender | null;
  marketingConsent: boolean;
}

// ── Organizer team management (Phase 6) ──────────────────────────────────────
export interface OrgInvitation {
  id: string;
  organizationId: string;
  email: string;
  roleKey: string;
  status: string;
  invitedByUserId: string | null;
  expiresAt: string;
  acceptedAt: string | null;
  createdAt: string | null;
}

// ── Platform admin console (Phase 6) ─────────────────────────────────────────
export interface AdminOrg {
  id: string;
  name: string;
  slug: string;
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
  connectDetailsSubmitted: boolean;
  feeBps: number | null;
  feeFlatCents: number | null;
  suspendedAt: string | null;
  suspendedReason: string | null;
  createdAt: string | null;
}

export interface AuditEntry {
  id: string;
  action: string;
  actorUserId: string | null;
  actorType: string | null;
  targetType: string | null;
  targetId: string | null;
  organizationId: string | null;
  metadata: Record<string, unknown> | null;
  ip: string | null;
  createdAt: string | null;
}

export interface OrganizerEvent {
  id: string;
  organizationId: string;
  title: string;
  subtitle: string | null;
  slug: string;
  description: string | null;
  imageUrl: string | null;
  refundPolicy: string | null;
  infoSections: EventInfoSection[];
  category: string | null;
  ageRestriction: AgeRestriction | null;
  venueId: string | null;
  status: EventStatus;
  doorsAt: string | null;
  startsAt: string | null;
  endsAt: string | null;
  timezone: string | null;
  currency: string;
}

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

export const AGE_RESTRICTION_LABELS: Record<AgeRestriction, string> = {
  ALL_AGES: 'All ages',
  AGES_16_PLUS: '16+',
  AGES_18_PLUS: '18+',
  AGES_21_PLUS: '21+',
};

export interface OrganizerTicketType {
  id: string;
  name: string;
  description: string | null;
  priceCents: number;
  currency: string;
  quantityTotal: number;
  maxPerOrder: number | null;
  status: 'ACTIVE' | 'HIDDEN';
}

export interface OrganizerPerformer {
  id: string;
  name: string;
  spotifyArtistId: string | null;
  imageUrl: string | null;
  genres: string[] | null;
  spotifyUrl: string | null;
  headliner: boolean;
  sortOrder: number;
}

// A Spotify search hit returned by GET /orgs/:id/artists/search (full-API mode).
export interface ArtistSearchResult {
  spotifyArtistId: string;
  name: string;
  imageUrl: string | null;
  genres: string[];
  spotifyUrl: string;
  followers: number | null;
}

export interface EventDetail {
  event: OrganizerEvent;
  ticketTypes: OrganizerTicketType[];
  performers: OrganizerPerformer[];
}

// Event-local date formatting: render in the EVENT's timezone, never the viewer's/server's.
export function formatEventTime(iso: string | null, timezone: string | null): string {
  if (!iso) return 'Date TBA';
  return new Intl.DateTimeFormat('en-US', {
    dateStyle: 'full',
    timeStyle: 'short',
    timeZone: timezone ?? 'UTC',
  }).format(new Date(iso));
}
