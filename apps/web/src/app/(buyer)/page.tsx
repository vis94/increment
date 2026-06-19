import Link from 'next/link';
import { apiGet } from '@/lib/api';
import { formatCents } from '@/lib/money';
import type { EventCard } from '@/lib/types';
import { EmptyState } from '@/components/EmptyState';

// Public marketplace / Discover (docs/design — light/editorial). SSR against the live API for
// SEO + freshness (§5A). Renders real data for date/title/organizer/price; event imagery,
// categories, and "selling fast" tags are placeholders until their backend fields land
// (next step — imageUrl expand-migration etc.).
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

  return (
    <div className="mx-auto max-w-[1280px]">
      <BuyerNav />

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

      <BuyerFooter />
    </div>
  );
}

/* ── Page chrome (buyer surface) ─────────────────────────────────────────────── */

function LogoMark({ size = 'md' }: { size?: 'md' | 'sm' }) {
  const dims = size === 'md' ? ['9px', '15px', '22px'] : ['7px', '12px', '18px'];
  const w = size === 'md' ? '5px' : '4px';
  return (
    <span className="flex items-end gap-[3px]" aria-hidden>
      <span className="rounded-[1px] bg-foreground" style={{ width: w, height: dims[0] }} />
      <span className="rounded-[1px] bg-foreground" style={{ width: w, height: dims[1] }} />
      <span className="rounded-[1px] bg-accent" style={{ width: w, height: dims[2] }} />
    </span>
  );
}

function BuyerNav() {
  return (
    <nav className="flex items-center justify-between border-b border-border px-6 py-6 sm:px-[50px]">
      <Link href="/" className="flex items-center gap-[11px] no-underline">
        <LogoMark />
        <span className="text-[21px] font-extrabold tracking-[-0.02em] text-foreground">
          Increment
        </span>
      </Link>
      <div className="hidden items-center gap-9 md:flex">
        <Link href="/" className="text-[15px] font-medium text-foreground no-underline">
          Discover
        </Link>
        <span className="text-[15px] font-medium text-muted-foreground">Venues</span>
        <Link
          href="/dashboard"
          className="text-[15px] font-medium text-muted-foreground no-underline hover:text-foreground"
        >
          For Organizers
        </Link>
        <span className="text-[15px] font-medium text-muted-foreground">Help</span>
      </div>
      <div className="flex items-center gap-5 sm:gap-[22px]">
        <span className="hidden text-[15px] font-semibold text-foreground sm:inline">Sign In</span>
        <Link
          href="/dashboard"
          className="rounded-full bg-foreground px-[22px] py-[11px] text-sm font-semibold text-background no-underline transition-opacity hover:opacity-90"
        >
          Sell Tickets
        </Link>
      </div>
    </nav>
  );
}

function BuyerFooter() {
  return (
    <footer className="flex flex-col items-center justify-between gap-4 border-t border-border bg-secondary px-6 py-10 sm:flex-row sm:px-[50px]">
      <div className="flex items-center gap-[11px]">
        <LogoMark size="sm" />
        <span className="text-[17px] font-extrabold tracking-[-0.02em] text-secondary-foreground">
          Increment
        </span>
      </div>
      <span className="font-mono text-xs text-muted-foreground">
        © 2026 Increment — Tickets, simplified.
      </span>
    </footer>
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
