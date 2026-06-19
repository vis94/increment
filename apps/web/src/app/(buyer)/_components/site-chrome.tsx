import Link from 'next/link';

// Shared buyer-surface chrome (nav + footer + logo mark). Server components — no client hooks.
// Used by every public buyer page (Discover, event detail, …) so the look stays consistent.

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

export function BuyerFooter() {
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
