// Shapes returned by the discovery API (apps/api discovery module). Duplicated here for now;
// promoting these to packages/contracts (shared DTOs) is the planned follow-up once the
// surface settles.

export interface EventCard {
  id: string;
  title: string;
  slug: string;
  description: string | null;
  imageUrl: string | null;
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
  imageUrl: string | null;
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
  slug: string;
  description: string | null;
  imageUrl: string | null;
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
