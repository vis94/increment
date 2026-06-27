import Link from 'next/link';
import { notFound } from 'next/navigation';
import { apiGet, ApiError } from '@/lib/api';
import { isClerkConfigured } from '@/lib/clerk';
import type { AgeRestriction, EventPage } from '@/lib/types';
import { TicketPurchase } from './TicketPurchase';
import { EventViewBeacon } from './EventViewBeacon';
import { EventLineup } from './EventLineup';
import { VenueMap } from './VenueMap';

// Public event page — the conversion surface (SEO). Availability is live, never static.
export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ orgSlug: string; eventSlug: string }>;
}) {
  const { orgSlug, eventSlug } = await params;
  try {
    const e = await apiGet<EventPage>(`/e/${orgSlug}/${eventSlug}`);
    return {
      title: `${e.title} — Increment`,
      description: e.subtitle ?? e.description ?? undefined,
      openGraph: e.imageUrl ? { images: [e.imageUrl] } : undefined,
    };
  } catch {
    return { title: 'Event — Increment' };
  }
}

const AGE_SHORT: Record<AgeRestriction, string> = {
  ALL_AGES: 'All ages',
  AGES_16_PLUS: '16+',
  AGES_18_PLUS: '18+',
  AGES_21_PLUS: '21+',
};

function fmt(iso: string | null, tz: string | null, opts: Intl.DateTimeFormatOptions): string | null {
  if (!iso) return null;
  return new Intl.DateTimeFormat('en-US', { ...opts, timeZone: tz ?? 'UTC' }).format(new Date(iso));
}

function runtimeLabel(start: string | null, end: string | null): string | null {
  if (!start || !end) return null;
  const ms = new Date(end).getTime() - new Date(start).getTime();
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const hrs = ms / 3_600_000;
  if (hrs < 1) return `~${Math.round(hrs * 60)} min`;
  const rounded = Math.round(hrs * 2) / 2;
  return `~${rounded % 1 === 0 ? rounded : rounded.toFixed(1)} hrs`;
}

const FACT_COLS: Record<number, string> = {
  1: 'grid-cols-1',
  2: 'grid-cols-2',
  3: 'grid-cols-3',
  4: 'grid-cols-2 sm:grid-cols-4',
};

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

  const venueShort = event.venue
    ? [event.venue.name, event.venue.city].filter(Boolean).join(', ')
    : null;
  const dateVenueLine = [fmt(event.startsAt, event.timezone, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }), venueShort]
    .filter(Boolean)
    .join(' · ');

  // Truthful availability signal for the hero badge (mirrors the buy widget's urgency).
  const live = event.ticketTypes.filter((t) => !t.soldOut);
  const allSoldOut = event.ticketTypes.length > 0 && live.length === 0;
  const lowestAvail = live.reduce<number | null>(
    (m, t) => (m == null ? t.available : Math.min(m, t.available)),
    null,
  );
  const sellingFast = !allSoldOut && lowestAvail != null && lowestAvail <= 10;

  // Quick facts — only the ones we actually have data for.
  const facts: { label: string; value: string }[] = [];
  const dateShort = fmt(event.startsAt, event.timezone, { weekday: 'short', month: 'short', day: 'numeric' });
  if (dateShort) facts.push({ label: 'Date', value: dateShort });
  const doors = fmt(event.doorsAt, event.timezone, { hour: 'numeric', minute: '2-digit' });
  if (doors) facts.push({ label: 'Doors', value: doors });
  if (event.ageRestriction) facts.push({ label: 'Ages', value: AGE_SHORT[event.ageRestriction] });
  const runtime = runtimeLabel(event.startsAt, event.endsAt);
  if (runtime) facts.push({ label: 'Runtime', value: runtime });

  const notes = [
    ...event.infoSections.map((s) => ({ title: s.heading, body: s.body })),
    ...(event.refundPolicy ? [{ title: 'Refund policy', body: event.refundPolicy }] : []),
  ];

  const monoCaps = 'font-mono text-xs uppercase tracking-[0.1em] text-muted-foreground';

  return (
    <>
      <EventViewBeacon eventId={event.id} />

      <article className="mx-auto max-w-[1200px]">
        {/* BREADCRUMB */}
        <div className="px-6 pt-5 font-mono text-xs tracking-[0.06em] text-muted-foreground sm:px-10">
          <Link href="/" className="text-muted-foreground no-underline hover:text-foreground">
            Discover
          </Link>
          {event.category && (
            <>
              <span className="mx-2 text-border">/</span>
              <span>{event.category}</span>
            </>
          )}
          <span className="mx-2 text-border">/</span>
          <span className="text-foreground">{event.title}</span>
        </div>

        {/* TWO-COLUMN LAYOUT — extra bottom padding below lg clears the fixed mobile price bar. */}
        <div className="grid gap-10 px-6 pb-28 pt-6 sm:px-10 lg:grid-cols-[1fr_360px] lg:gap-12 lg:pb-16">
          {/* ── LEFT: event content ── */}
          <div className="min-w-0 space-y-11">
            {/* HERO */}
            <div className="relative aspect-[16/10] overflow-hidden rounded-[20px] poster-hatch">
              {event.imageUrl ? (
                // eslint-disable-next-line @next/next/no-img-element -- organizer-supplied arbitrary URL
                <img
                  src={event.imageUrl}
                  alt={event.title}
                  className="absolute inset-0 h-full w-full object-cover"
                />
              ) : (
                <div className="absolute inset-0 flex items-center justify-center">
                  <span className={monoCaps}>event hero image</span>
                </div>
              )}
              <div className="absolute left-5 top-5 flex gap-2">
                {event.category && (
                  <span className="rounded-lg bg-background/90 px-3 py-1.5 text-xs font-semibold text-foreground backdrop-blur-sm">
                    {event.category}
                  </span>
                )}
                {allSoldOut ? (
                  <span className="rounded-lg bg-foreground px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.06em] text-background">
                    Sold out
                  </span>
                ) : (
                  sellingFast && (
                    <span className="rounded-lg bg-accent px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.06em] text-accent-foreground">
                      Selling fast
                    </span>
                  )
                )}
              </div>
            </div>

            {/* TITLE */}
            <div>
              {dateVenueLine && (
                <div className="mb-3.5 font-mono text-[13px] font-medium uppercase tracking-[0.12em] text-muted-foreground">
                  {dateVenueLine}
                </div>
              )}
              <h1 className="text-4xl font-extrabold leading-[0.98] tracking-[-0.035em] text-foreground sm:text-5xl lg:text-[58px]">
                {event.title}
              </h1>
              {event.subtitle && (
                <p className="mt-4 max-w-[600px] text-lg leading-[1.55] text-muted-foreground">
                  {event.subtitle}
                </p>
              )}
            </div>

            {/* QUICK FACTS */}
            {facts.length > 0 && (
              <div
                className={`grid gap-px overflow-hidden rounded-2xl border border-border bg-border ${FACT_COLS[facts.length] ?? 'grid-cols-2 sm:grid-cols-4'}`}
              >
                {facts.map((f) => (
                  <div key={f.label} className="bg-card px-5 py-[18px]">
                    <div className="mb-1.5 font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
                      {f.label}
                    </div>
                    <div className="text-[15px] font-bold text-foreground">{f.value}</div>
                  </div>
                ))}
              </div>
            )}

            {/* ABOUT */}
            {event.description && (
              <section>
                <h2 className="mb-4 text-2xl font-extrabold tracking-[-0.02em]">About this event</h2>
                <p className="max-w-[620px] whitespace-pre-line text-base leading-[1.7] text-foreground/80">
                  {event.description}
                </p>
              </section>
            )}

            {/* LINEUP */}
            <EventLineup performers={event.performers} />

            {/* VENUE */}
            {event.venue && (
              <section>
                <h2 className="mb-[18px] text-2xl font-extrabold tracking-[-0.02em]">Venue</h2>
                <VenueMap venue={event.venue} />
              </section>
            )}

            {/* GOOD TO KNOW */}
            {notes.length > 0 && (
              <section>
                <h2 className="mb-[18px] text-2xl font-extrabold tracking-[-0.02em]">Good to know</h2>
                <div className="grid gap-3.5 sm:grid-cols-2">
                  {notes.map((n, i) => (
                    <div key={i} className="rounded-2xl border border-border p-5">
                      <div className="mb-1.5 text-[15px] font-bold text-foreground">{n.title}</div>
                      <div className="whitespace-pre-line text-sm leading-[1.5] text-muted-foreground">
                        {n.body}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>

          {/* ── RIGHT: buy widget (sticky, rides the scroll, always fully visible) ── */}
          <aside className="lg:sticky lg:top-6 lg:self-start lg:max-h-[calc(100dvh-3rem)] lg:overflow-y-auto">
            <TicketPurchase event={event} clerkEnabled={isClerkConfigured()} />
          </aside>
        </div>
      </article>
    </>
  );
}
