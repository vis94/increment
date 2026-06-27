import Link from 'next/link';
import { apiGet } from '@/lib/api';
import { formatCents } from '@/lib/money';
import type { EventCard } from '@/lib/types';
import { EmptyState } from '@/components/EmptyState';

// Public marketplace / Discover (docs/design — light/editorial). SSR against the live API for
// SEO + freshness (§5A). Renders real data for date/title/organizer/price; event imagery,
// categories, and "selling fast" tags are placeholders until their backend fields land
// (next step — imageUrl expand-migration etc.).
//
// Two layouts, one data fetch: <MobileDiscover> (base breakpoint — design "Increment Discovery
// Mobile": single-line search, horizontal chip + trending rails, a vertical this-week list, with
// the bottom tab bar from the (buyer) layout) and <DesktopDiscover> (md+ — the existing editorial
// hero + multi-field search + square-card grid). Each is CSS-toggled (md:hidden / hidden md:block).
export const dynamic = 'force-dynamic';

const CATEGORIES = ['All Events', 'Music', 'Comedy', 'Sports', 'Theater', 'Nightlife'];

export default async function DiscoverPage() {
  let events: EventCard[] | null = null;
  try {
    events = await apiGet<EventCard[]>('/events');
  } catch {
    events = null;
  }

  const featured = events?.[0] ?? null;
  const rest = events ? events.slice(1) : [];
  // "Trending" has no backend signal yet, so the rail is currently a slice of the same catalog
  // (scaffold, like the category chips). It becomes a real ranking when that field lands.
  const trending = rest.slice(0, 8);

  return (
    <>
      <MobileDiscover events={events} featured={featured} rest={rest} trending={trending} />
      <DesktopDiscover events={events} featured={featured} rest={rest} />
    </>
  );
}

/* ── Desktop layout (md+) — existing editorial marketplace ────────────────────── */

function DesktopDiscover({
  events,
  featured,
  rest,
}: {
  events: EventCard[] | null;
  featured: EventCard | null;
  rest: EventCard[];
}) {
  return (
    <div className="mx-auto hidden max-w-[1280px] md:block">
      {/* HERO */}
      <section className="px-6 pb-10 pt-12 sm:px-[50px] sm:pt-16">
        <p className="mb-5 font-mono text-[13px] font-medium uppercase tracking-[0.14em] text-muted-foreground">
          Discover
        </p>
        <h1 className="max-w-[900px] text-5xl font-extrabold leading-[0.98] tracking-[-0.035em] sm:text-6xl lg:text-[74px]">
          Find your
          <br />
          next night{' '}
          <span style={{ color: 'var(--headline-muted)' }}>out.</span>
        </h1>

        {/* SEARCH BAR — visual scaffold; wiring rides search backend work */}
        <div className="mt-10 flex max-w-[880px] flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-[0_8px_30px_rgba(0,0,0,0.06)] sm:flex-row sm:items-stretch">
          <SearchField label="What" value="Artists, teams, shows…" className="sm:flex-[1.4]" />
          <SearchField
            label="Where"
            value="Anywhere"
            className="border-t border-border sm:border-l sm:border-t-0"
          />
          <SearchField
            label="When"
            value="Any date"
            muted
            className="border-t border-border sm:border-l sm:border-t-0"
          />
          <div className="flex items-center p-2">
            <button className="flex h-full w-full items-center justify-center rounded-xl bg-accent px-8 py-3 text-[15px] font-bold text-accent-foreground transition-opacity hover:opacity-90 sm:w-auto">
              Search
            </button>
          </div>
        </div>
      </section>

      {/* CATEGORY CHIPS — visual scaffold; filtering rides category backend work */}
      <section className="flex flex-wrap gap-2.5 px-6 pb-8 pt-2 sm:px-[50px]">
        {CATEGORIES.map((c, i) => (
          <span
            key={c}
            className={
              i === 0
                ? 'rounded-full bg-foreground px-5 py-2.5 text-sm font-semibold text-background'
                : 'rounded-full border border-border bg-card px-5 py-2.5 text-sm font-semibold text-foreground/80 transition-colors hover:border-foreground/30'
            }
          >
            {c}
          </span>
        ))}
      </section>

      {/* FEATURED */}
      {featured && (
        <section className="px-6 pb-4 sm:px-[50px]">
          <FeaturedCard event={featured} />
        </section>
      )}

      {/* GRID */}
      <section className="px-6 pb-14 sm:px-[50px]">
        <div className="flex items-baseline justify-between pb-[18px] pt-[34px]">
          <h2 className="text-[26px] font-extrabold tracking-[-0.02em]">Happening this week</h2>
          <span className="text-sm font-semibold text-muted-foreground">View all →</span>
        </div>

        {events === null ? (
          <EmptyState
            title="We couldn't load events just now"
            description="Please refresh in a moment."
          />
        ) : events.length === 0 ? (
          <EmptyState
            title="No events on sale right now"
            description="Check back soon — new events are added all the time."
          />
        ) : (
          <div className="grid grid-cols-1 gap-7 sm:grid-cols-2 lg:grid-cols-3">
            {rest.map((e) => (
              <EventGridCard key={e.id} event={e} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

/* ── Mobile layout (docs/design — Increment Discovery Mobile) ─────────────────── */

function MobileDiscover({
  events,
  featured,
  rest,
  trending,
}: {
  events: EventCard[] | null;
  featured: EventCard | null;
  rest: EventCard[];
  trending: EventCard[];
}) {
  return (
    <div className="md:hidden">
      {/* HERO */}
      <section className="px-5 pt-6">
        <p className="mb-3 font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-muted-foreground">
          Discover · San Francisco
        </p>
        <h1 className="text-[40px] font-extrabold leading-[0.98] tracking-[-0.035em]">
          Find your
          <br />
          next night{' '}
          <span style={{ color: 'var(--headline-muted)' }}>out.</span>
        </h1>
      </section>

      {/* SEARCH — visual scaffold; wiring rides search backend work */}
      <div className="mx-5 mt-[22px] flex items-center gap-3 rounded-[14px] border border-border bg-card px-4 py-[15px] shadow-[0_6px_20px_rgba(0,0,0,0.05)]">
        <span aria-hidden className="text-[18px] leading-none text-muted-foreground">
          ⌕
        </span>
        <span className="min-w-0 flex-1 truncate text-[15px] font-semibold text-muted-foreground">
          Artists, teams, shows…
        </span>
        <span className="flex-none rounded-[9px] bg-accent px-4 py-2 text-[13px] font-bold text-accent-foreground">
          Search
        </span>
      </div>

      {/* CATEGORY CHIPS — horizontal scroll; filtering rides category backend work */}
      <div className="no-scrollbar mt-[18px] flex gap-[9px] overflow-x-auto px-5 pb-0.5">
        {CATEGORIES.map((c, i) => (
          <span
            key={c}
            className={
              i === 0
                ? 'flex-none whitespace-nowrap rounded-full bg-foreground px-[17px] py-[9px] text-sm font-semibold text-background'
                : 'flex-none whitespace-nowrap rounded-full border border-border bg-card px-[17px] py-[9px] text-sm font-semibold text-foreground/80'
            }
          >
            {c}
          </span>
        ))}
      </div>

      {/* FEATURED */}
      {featured && (
        <section className="px-5 pt-[26px]">
          <MobileFeaturedCard event={featured} />
        </section>
      )}

      {/* TRENDING RAIL */}
      {trending.length > 0 && (
        <section className="pt-[30px]">
          <div className="mb-3.5 flex items-baseline justify-between px-5">
            <h3 className="text-[21px] font-extrabold tracking-[-0.02em]">Trending now</h3>
            <span className="text-[13px] font-semibold text-muted-foreground">See all →</span>
          </div>
          <div
            className="no-scrollbar flex gap-3.5 overflow-x-auto px-5 pb-1"
            style={{ scrollSnapType: 'x proximity' }}
          >
            {trending.map((e) => (
              <MobileRailCard key={e.id} event={e} />
            ))}
          </div>
        </section>
      )}

      {/* HAPPENING THIS WEEK — vertical list */}
      <section className="px-5 pb-8 pt-8">
        <div className="mb-4 flex items-baseline justify-between">
          <h3 className="text-[21px] font-extrabold tracking-[-0.02em]">Happening this week</h3>
          <span className="text-[13px] font-semibold text-muted-foreground">View all →</span>
        </div>

        {events === null ? (
          <EmptyState
            title="We couldn't load events just now"
            description="Please refresh in a moment."
          />
        ) : events.length === 0 ? (
          <EmptyState
            title="No events on sale right now"
            description="Check back soon — new events are added all the time."
          />
        ) : (
          <div className="flex flex-col gap-3.5">
            {rest.map((e) => (
              <MobileListCard key={e.id} event={e} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function MobileFeaturedCard({ event }: { event: EventCard }) {
  return (
    <Link
      href={`/e/${event.organization.slug}/${event.slug}`}
      className="block overflow-hidden rounded-[18px] border border-border bg-secondary no-underline transition-transform active:scale-[0.99]"
    >
      <div className="relative flex aspect-[16/10] items-center justify-center overflow-hidden poster-hatch">
        {event.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- organizer-supplied arbitrary URL
          <img
            src={event.imageUrl}
            alt={event.title}
            className="absolute inset-0 h-full w-full object-cover"
          />
        ) : (
          <span className="font-mono text-[11px] uppercase tracking-[0.1em] text-muted-foreground">
            festival hero image
          </span>
        )}
        <span className="absolute left-3.5 top-3.5 rounded-[7px] bg-accent px-[11px] py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-accent-foreground">
          Featured
        </span>
      </div>
      <div className="p-5 pb-[22px]">
        <div className="mb-2.5 font-mono text-[11px] uppercase tracking-[0.1em] text-muted-foreground">
          {shortDate(event.startsAt, event.timezone)} · {locationLabel(event)}
        </div>
        <h2 className="mb-2.5 text-[30px] font-extrabold leading-none tracking-[-0.03em]">
          {event.title}
        </h2>
        {event.description && (
          <p className="mb-5 text-sm leading-[1.5] text-muted-foreground line-clamp-2">
            {event.description}
          </p>
        )}
        <div className="flex items-center gap-4">
          <span className="rounded-full bg-foreground px-[22px] py-3 text-sm font-semibold text-background">
            Get Tickets
          </span>
          <PriceTag cents={event.priceFromCents} currency={event.currency} />
        </div>
      </div>
    </Link>
  );
}

function MobileRailCard({ event }: { event: EventCard }) {
  return (
    <Link
      href={`/e/${event.organization.slug}/${event.slug}`}
      className="block w-[200px] flex-none no-underline transition-transform active:scale-[0.99]"
      style={{ scrollSnapAlign: 'start' }}
    >
      <div className="relative aspect-[5/6] w-[200px] overflow-hidden rounded-[14px]">
        {event.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- organizer-supplied arbitrary URL
          <img
            src={event.imageUrl}
            alt={event.title}
            className="absolute inset-0 h-full w-full object-cover"
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center poster-hatch">
            <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground">
              event poster
            </span>
          </div>
        )}
        {event.category && (
          <span className="absolute left-[11px] top-[11px] rounded-[7px] bg-white/90 px-2.5 py-1 text-[11px] font-semibold text-foreground backdrop-blur-sm">
            {catLabel(event.category)}
          </span>
        )}
      </div>
      <div className="pt-3">
        <div className="mb-1.5 font-mono text-[11px] font-medium uppercase tracking-[0.06em] text-muted-foreground">
          {shortDate(event.startsAt, event.timezone)}
        </div>
        <div className="mb-1 text-[17px] font-bold leading-[1.15] tracking-[-0.015em] line-clamp-2">
          {event.title}
        </div>
        <div className="text-[13px] font-medium text-muted-foreground line-clamp-1">
          {locationLabel(event)}
        </div>
      </div>
    </Link>
  );
}

function MobileListCard({ event }: { event: EventCard }) {
  return (
    <Link
      href={`/e/${event.organization.slug}/${event.slug}`}
      className="-mx-2 flex items-stretch gap-3.5 rounded-2xl p-2 no-underline transition-colors active:bg-secondary"
    >
      <div className="relative h-24 w-24 flex-none overflow-hidden rounded-[13px]">
        {event.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- organizer-supplied arbitrary URL
          <img
            src={event.imageUrl}
            alt={event.title}
            className="absolute inset-0 h-full w-full object-cover"
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center poster-hatch">
            <span className="font-mono text-[8px] uppercase tracking-[0.06em] text-muted-foreground">
              poster
            </span>
          </div>
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col justify-center">
        <div className="mb-1 font-mono text-[10.5px] font-medium uppercase tracking-[0.06em] text-muted-foreground">
          {shortDate(event.startsAt, event.timezone)}
          {event.category ? ` · ${catLabel(event.category)}` : ''}
        </div>
        <div className="mb-1 text-[17px] font-bold leading-[1.15] tracking-[-0.015em] line-clamp-1">
          {event.title}
        </div>
        <div className="mb-2 text-[13px] font-medium text-muted-foreground line-clamp-1">
          {locationLabel(event)}
        </div>
        <PriceTag cents={event.priceFromCents} currency={event.currency} />
      </div>
    </Link>
  );
}

/* ── Search field (display-only scaffold) ────────────────────────────────────── */

function SearchField({
  label,
  value,
  muted,
  className = '',
}: {
  label: string;
  value: string;
  muted?: boolean;
  className?: string;
}) {
  return (
    <div className={`px-6 py-[18px] ${className}`}>
      <div className="mb-1.5 font-mono text-[11px] uppercase tracking-[0.1em] text-muted-foreground">
        {label}
      </div>
      <div className={`text-base font-semibold ${muted ? 'text-muted-foreground' : 'text-foreground'}`}>
        {value}
      </div>
    </div>
  );
}

/* ── Event cards ─────────────────────────────────────────────────────────────── */

function FeaturedCard({ event }: { event: EventCard }) {
  return (
    <Link
      href={`/e/${event.organization.slug}/${event.slug}`}
      className="flex flex-col overflow-hidden rounded-[20px] border border-border bg-secondary no-underline sm:flex-row"
    >
      <div className="relative flex min-h-[240px] flex-1 items-center justify-center overflow-hidden poster-hatch sm:min-h-[340px] sm:flex-[1.25]">
        {event.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- organizer-supplied arbitrary URL
          <img
            src={event.imageUrl}
            alt={event.title}
            className="absolute inset-0 h-full w-full object-cover"
          />
        ) : (
          <span className="font-mono text-xs uppercase tracking-[0.1em] text-muted-foreground">
            festival hero image
          </span>
        )}
        <span className="absolute left-[22px] top-[22px] rounded-[7px] bg-accent px-3 py-[7px] font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-accent-foreground">
          Featured
        </span>
      </div>
      <div className="flex flex-1 flex-col justify-center p-8 sm:p-11">
        <div className="mb-3.5 font-mono text-xs uppercase tracking-[0.1em] text-muted-foreground">
          {shortDate(event.startsAt, event.timezone)} · {locationLabel(event)}
        </div>
        <h3 className="mb-3.5 text-3xl font-extrabold leading-none tracking-[-0.03em] sm:text-[42px]">
          {event.title}
        </h3>
        {event.description && (
          <p className="mb-7 max-w-[380px] text-base leading-relaxed text-muted-foreground line-clamp-2">
            {event.description}
          </p>
        )}
        <div className="flex items-center gap-[18px]">
          <span className="rounded-full bg-foreground px-[26px] py-[13px] text-[15px] font-semibold text-background">
            Get Tickets
          </span>
          <PriceTag cents={event.priceFromCents} currency={event.currency} />
        </div>
      </div>
    </Link>
  );
}

function EventGridCard({ event }: { event: EventCard }) {
  return (
    <Link
      href={`/e/${event.organization.slug}/${event.slug}`}
      className="group flex flex-col no-underline"
    >
      <div className="relative aspect-square overflow-hidden rounded-[14px]">
        {event.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- organizer-supplied arbitrary URL
          <img
            src={event.imageUrl}
            alt={event.title}
            className="absolute inset-0 h-full w-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.03]"
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center poster-hatch transition-transform duration-500 ease-out group-hover:scale-[1.03]">
            <span className="font-mono text-[11px] uppercase tracking-[0.08em] text-muted-foreground">
              event poster
            </span>
          </div>
        )}
      </div>
      <div className="pt-4 transition-transform duration-200 group-hover:-translate-y-0.5">
        <div className="mb-[7px] font-mono text-xs font-medium uppercase tracking-[0.06em] text-muted-foreground">
          {shortDate(event.startsAt, event.timezone)}
        </div>
        <div className="mb-1.5 text-[19px] font-bold leading-[1.15] tracking-[-0.015em]">
          {event.title}
        </div>
        <div className="mb-3.5 text-sm font-medium text-muted-foreground">
          {locationLabel(event)}
        </div>
        <div className="flex items-center justify-between border-t border-border pt-3.5">
          <PriceTag cents={event.priceFromCents} currency={event.currency} />
          <span className="text-[13px] font-semibold text-foreground">Tickets →</span>
        </div>
      </div>
    </Link>
  );
}

function PriceTag({ cents, currency }: { cents: number | null; currency: string }) {
  if (cents == null) {
    return <span className="font-mono text-[13px] text-muted-foreground">Tickets soon</span>;
  }
  if (cents === 0) {
    return <span className="font-mono text-[13px] font-semibold text-foreground">Free</span>;
  }
  return (
    <span className="font-mono text-[13px] text-muted-foreground">
      from{' '}
      <span className="font-semibold text-foreground">{formatCents(cents, currency)}</span>
    </span>
  );
}

/* ── Helpers ─────────────────────────────────────────────────────────────────── */

// Display label for a backend category slug ("music" → "Music").
function catLabel(c: string): string {
  return c.charAt(0).toUpperCase() + c.slice(1);
}

// Card location line: venue (and city) when set, else the organizer name.
function locationLabel(e: EventCard): string {
  if (e.venue) return e.venue.city ? `${e.venue.name} · ${e.venue.city}` : e.venue.name;
  return e.organization.name;
}

// Editorial short date in the event's timezone (never the viewer's): "Sat · Jun 21".
function shortDate(iso: string | null, tz: string | null): string {
  if (!iso) return 'Date TBA';
  const date = new Date(iso);
  const timeZone = tz ?? 'UTC';
  const wd = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone }).format(date);
  const md = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone }).format(
    date,
  );
  return `${wd} · ${md}`;
}
