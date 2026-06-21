import { notFound } from 'next/navigation';
import { CalendarDays, DoorOpen, MapPin, ShieldCheck } from 'lucide-react';
import { apiGet, ApiError } from '@/lib/api';
import { isClerkConfigured } from '@/lib/clerk';
import { AGE_RESTRICTION_LABELS, formatEventTime, type EventPage } from '@/lib/types';
import { Badge } from '@/components/ui/badge';
import { TicketPurchase } from './TicketPurchase';
import { EventViewBeacon } from './EventViewBeacon';
import { EventLineup } from './EventLineup';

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

  const venueLine = event.venue
    ? [event.venue.name, event.venue.city, event.venue.region].filter(Boolean).join(', ')
    : null;
  const addressLine = event.venue
    ? [event.venue.address1, event.venue.address2].filter(Boolean).join(', ')
    : null;

  return (
    <>
      <EventViewBeacon eventId={event.id} />

      <article className="mx-auto max-w-[1280px] px-6 pb-16 sm:px-[50px]">
        {/* HERO */}
        <div className="grid items-start gap-8 pt-8 lg:grid-cols-[1.1fr_1fr] lg:gap-12 lg:pt-12">
          <div className="relative aspect-[4/3] overflow-hidden rounded-2xl poster-hatch">
            {event.imageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element -- organizer-supplied arbitrary URL
              <img src={event.imageUrl} alt={event.title} className="absolute inset-0 h-full w-full object-cover" />
            ) : (
              <div className="absolute inset-0 flex items-center justify-center">
                <span className="font-mono text-xs uppercase tracking-[0.1em] text-muted-foreground">
                  event poster
                </span>
              </div>
            )}
          </div>

          <div className="flex flex-col">
            {event.category && (
              <Badge variant="accent" className="mb-4 uppercase">
                {event.category}
              </Badge>
            )}
            <h1 className="text-4xl font-extrabold leading-[1.02] tracking-[-0.03em] sm:text-5xl">
              {event.title}
            </h1>
            {event.subtitle && (
              <p className="mt-3 text-lg text-muted-foreground">{event.subtitle}</p>
            )}

            <dl className="mt-7 space-y-3.5">
              <MetaRow icon={<CalendarDays />}>{formatEventTime(event.startsAt, event.timezone)}</MetaRow>
              {event.doorsAt && (
                <MetaRow icon={<DoorOpen />}>Doors {timeOnly(event.doorsAt, event.timezone)}</MetaRow>
              )}
              {venueLine && <MetaRow icon={<MapPin />}>{venueLine}</MetaRow>}
              {event.ageRestriction && (
                <MetaRow icon={<ShieldCheck />}>{AGE_RESTRICTION_LABELS[event.ageRestriction]}</MetaRow>
              )}
            </dl>

            <p className="mt-6 font-mono text-xs uppercase tracking-[0.1em] text-muted-foreground">
              Presented by {event.organization.name}
            </p>
          </div>
        </div>

        {/* BODY: details + sticky ticket panel */}
        <div className="mt-12 grid gap-10 lg:grid-cols-[1fr_360px] lg:gap-14">
          <div className="space-y-10">
            {event.description && (
              <Section title="About">
                <p className="whitespace-pre-line leading-relaxed text-foreground/90">
                  {event.description}
                </p>
              </Section>
            )}

            <EventLineup performers={event.performers} />

            {event.venue && (
              <Section title="Location">
                <p className="font-medium">{event.venue.name}</p>
                {addressLine && <p className="text-muted-foreground">{addressLine}</p>}
                <p className="text-muted-foreground">
                  {[event.venue.city, event.venue.region, event.venue.postalCode]
                    .filter(Boolean)
                    .join(', ')}
                </p>
              </Section>
            )}

            {event.infoSections.length > 0 && (
              <Section title="Good to know">
                <div className="space-y-5">
                  {event.infoSections.map((s, i) => (
                    <div key={i}>
                      {s.heading && <h3 className="font-semibold">{s.heading}</h3>}
                      {s.body && (
                        <p className="mt-1 whitespace-pre-line text-muted-foreground">{s.body}</p>
                      )}
                    </div>
                  ))}
                </div>
              </Section>
            )}

            {event.refundPolicy && (
              <Section title="Refund policy">
                <p className="whitespace-pre-line text-muted-foreground">{event.refundPolicy}</p>
              </Section>
            )}
          </div>

          {/* Desktop: the ticket panel sticks to the top and rides the scroll, so it's always in
              view. If it's taller than the viewport it scrolls internally (max-height + overflow),
              keeping the whole panel reachable. Mobile: inline at the end of the content. */}
          <aside className="lg:sticky lg:top-8 lg:self-start lg:max-h-[calc(100dvh-4rem)] lg:overflow-y-auto">
            <TicketPurchase event={event} clerkEnabled={isClerkConfigured()} />
          </aside>
        </div>
      </article>
    </>
  );
}

function MetaRow({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3 text-[15px] text-foreground">
      <span className="text-accent [&_svg]:size-[18px]" aria-hidden>
        {icon}
      </span>
      <span>{children}</span>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="mb-3 text-xl font-extrabold tracking-[-0.02em]">{title}</h2>
      {children}
    </section>
  );
}

function timeOnly(iso: string, tz: string | null): string {
  return new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: tz ?? 'UTC',
  }).format(new Date(iso));
}
