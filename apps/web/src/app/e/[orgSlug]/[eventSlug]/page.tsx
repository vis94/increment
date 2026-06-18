import { notFound } from 'next/navigation';
import { apiGet, ApiError } from '@/lib/api';
import { formatEventTime, type EventPage } from '@/lib/types';
import { TicketPurchase } from './TicketPurchase';
import { EventViewBeacon } from './EventViewBeacon';

// Public event page (SEO surface). Availability must be live — never static.
export const dynamic = 'force-dynamic';

export default async function EventPublicPage({
  params,
}: {
  params: Promise<{ orgSlug: string; eventSlug: string }>;
}) {
  const { orgSlug, eventSlug } = await params;

  let event: EventPage;
  try {
    event = await apiGet<EventPage>(`/e/${orgSlug}/${eventSlug}`);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) notFound();
    throw e;
  }

  return (
    <>
      <EventViewBeacon eventId={event.id} />
      <h1 style={{ marginBottom: '0.25rem' }}>{event.title}</h1>
      <p className="muted" style={{ marginTop: 0 }}>
        {formatEventTime(event.startsAt, event.timezone)} · presented by {event.organization.name}
      </p>
      {event.description && <p>{event.description}</p>}

      <h2>Tickets</h2>
      <TicketPurchase event={event} />
    </>
  );
}
