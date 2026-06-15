import Link from 'next/link';
import { apiGet } from '@/lib/api';
import { formatCents } from '@/lib/money';
import { formatEventTime, type EventCard } from '@/lib/types';

// Live marketplace listing — always rendered against the API (no build-time prerender).
export const dynamic = 'force-dynamic';

export default async function HomePage() {
  // Resilient listing: a transient API/DB hiccup shows a friendly notice, never a white screen.
  let events: EventCard[] | null = null;
  try {
    events = await apiGet<EventCard[]>('/events');
  } catch {
    events = null;
  }

  if (events === null) {
    return (
      <>
        <h1>Upcoming events</h1>
        <p className="muted">We couldn't load events just now — please refresh in a moment.</p>
      </>
    );
  }

  return (
    <>
      <h1>Upcoming events</h1>
      {events.length === 0 && (
        <p className="muted">No events on sale right now — check back soon.</p>
      )}
      {events.map((e) => (
        <Link
          key={e.id}
          href={`/e/${e.organization.slug}/${e.slug}`}
          style={{ color: 'inherit', textDecoration: 'none' }}
        >
          <div className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem' }}>
              <div>
                <strong>{e.title}</strong>
                <div className="muted">
                  {formatEventTime(e.startsAt, e.timezone)} · by {e.organization.name}
                </div>
              </div>
              <div style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                {e.priceFromCents != null && (
                  <span>from {formatCents(e.priceFromCents, e.currency)}</span>
                )}
              </div>
            </div>
          </div>
        </Link>
      ))}
    </>
  );
}
