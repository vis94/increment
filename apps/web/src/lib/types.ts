// Shapes returned by the discovery API (apps/api discovery module). Duplicated here for now;
// promoting these to packages/contracts (shared DTOs) is the planned follow-up once the
// surface settles.

export interface EventCard {
  id: string;
  title: string;
  slug: string;
  description: string | null;
  startsAt: string | null;
  endsAt: string | null;
  timezone: string | null;
  currency: string;
  organization: { name: string; slug: string };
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

export interface EventPage {
  id: string;
  title: string;
  slug: string;
  description: string | null;
  startsAt: string | null;
  endsAt: string | null;
  timezone: string | null;
  currency: string;
  organization: { name: string; slug: string };
  ticketTypes: EventPageTicketType[];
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

export interface UserProfile {
  userId: string;
  email: string;
  name: string | null;
  phone: string | null;
  marketingConsent: boolean;
}

export interface OrganizerEvent {
  id: string;
  organizationId: string;
  title: string;
  slug: string;
  description: string | null;
  status: EventStatus;
  startsAt: string | null;
  endsAt: string | null;
  timezone: string | null;
  currency: string;
}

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

export interface EventDetail {
  event: OrganizerEvent;
  ticketTypes: OrganizerTicketType[];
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
