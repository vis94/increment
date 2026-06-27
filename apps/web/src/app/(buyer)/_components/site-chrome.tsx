import Link from 'next/link';
import { isClerkConfigured } from '@/lib/clerk';
import { BuyerAuthControls } from './auth-controls';

// Shared buyer-surface chrome (nav + footer + logo mark). Rendered once by the (buyer) layout, so
// every attendee page shares it. This is the ATTENDEE surface — its only crossover to the organizer
// Studio is the "Sell Tickets" entry; the surfaces never share chrome (one identity, two surfaces).

export function LogoMark({ size = 'md' }: { size?: 'md' | 'sm' }) {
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

export function BuyerNav() {
  const clerkEnabled = isClerkConfigured();
  return (
    <>
      {/* MOBILE nav (docs/design — Discovery Mobile): sticky, blurred; logo + location pill +
          auth. The "Sell Tickets" crossover and primary tabs move to the bottom tab bar. */}
      <nav className="sticky top-0 z-20 flex items-center justify-between border-b border-border bg-background/90 px-[18px] py-3.5 backdrop-blur-md md:hidden">
        <Link href="/" className="flex items-center gap-2 no-underline">
          <LogoMark size="sm" />
          <span className="text-[18px] font-extrabold tracking-[-0.02em] text-foreground">
            Increment
          </span>
        </Link>
        <div className="flex items-center gap-2.5">
          {/* Location is display-only scaffold — geo selection rides the search backend. */}
          <span className="flex items-center gap-1.5 rounded-full bg-secondary px-[13px] py-[7px] text-[13px] font-semibold text-secondary-foreground">
            <span aria-hidden className="text-muted-foreground">
              ◷
            </span>
            SF
          </span>
          {clerkEnabled && <BuyerAuthControls />}
        </div>
      </nav>

      {/* DESKTOP nav (md+) — unchanged editorial top bar. */}
      <nav className="hidden border-b border-border md:block">
        <div className="mx-auto flex max-w-[1280px] items-center justify-between px-6 py-6 sm:px-[50px]">
          <Link href="/" className="flex items-center gap-[11px] no-underline">
            <LogoMark />
            <span className="text-[21px] font-extrabold tracking-[-0.02em] text-foreground">
              Increment
            </span>
          </Link>
          <div className="flex items-center gap-9">
            <Link href="/" className="text-[15px] font-medium text-foreground no-underline">
              Discover
            </Link>
            <span className="text-[15px] font-medium text-muted-foreground">Venues</span>
            <span className="text-[15px] font-medium text-muted-foreground">Help</span>
          </div>
          <div className="flex items-center gap-5 sm:gap-[22px]">
            {clerkEnabled && <BuyerAuthControls />}
            {/* Crossover to the organizer Studio — the one link between the two surfaces. */}
            <Link
              href="/dashboard"
              className="rounded-full bg-foreground px-[22px] py-[11px] text-sm font-semibold text-background no-underline transition-opacity hover:opacity-90"
            >
              Sell Tickets
            </Link>
          </div>
        </div>
      </nav>
    </>
  );
}

export function BuyerFooter() {
  return (
    <footer className="hidden border-t border-border bg-secondary md:block">
      <div className="mx-auto flex max-w-[1280px] flex-col items-center justify-between gap-4 px-6 py-10 sm:flex-row sm:px-[50px]">
        <div className="flex items-center gap-[11px]">
          <LogoMark size="sm" />
          <span className="text-[17px] font-extrabold tracking-[-0.02em] text-secondary-foreground">
            Increment
          </span>
        </div>
        <span className="font-mono text-xs text-muted-foreground">
          © 2026 Increment — Tickets, simplified.
        </span>
      </div>
    </footer>
  );
}
