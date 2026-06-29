'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

// Mobile-only bottom tab bar (docs/design — Discovery Mobile). Part of the buyer app-shell chrome:
// fixed, blurred, safe-area-aware. Hidden at md+ where the desktop BuyerNav takes over. Discover
// and Tickets route to real surfaces; Search and Saved are visual scaffolds (no Search/Saved
// backend yet — same convention as the Discover search bar / category chips).
type Tab = { key: string; icon: string; label: string; href: string };

const TABS: Tab[] = [
  { key: 'discover', icon: '⌂', label: 'Discover', href: '/' },
  { key: 'search', icon: '⌕', label: 'Search', href: '/' },
  { key: 'saved', icon: '♡', label: 'Saved', href: '/account' },
  { key: 'tickets', icon: '◳', label: 'Tickets', href: '/account' },
];

// Which tab owns the current route. Discover covers the marketplace (home + event pages);
// Tickets covers the attendee account surface. Search/Saved never light up (no own route).
function activeKey(pathname: string): string {
  if (pathname.startsWith('/account')) return 'tickets';
  if (pathname === '/' || pathname.startsWith('/e/')) return 'discover';
  return 'discover';
}

export function MobileTabBar() {
  const pathname = usePathname() ?? '/';

  // The event-detail page owns the bottom of the mobile viewport with its own fixed buy bar +
  // ticket sheet; the tab bar (also fixed bottom-0) would sit on top of and cover it. Hide the tab
  // bar there so the buy module is reachable. (Both routes are marketplace surfaces anyway.)
  if (pathname.startsWith('/e/')) return null;

  const active = activeKey(pathname);

  return (
    <nav
      aria-label="Primary"
      className="fixed inset-x-0 bottom-0 z-30 flex items-start justify-between border-t border-border bg-background/95 px-6 pt-[9px] backdrop-blur-md md:hidden"
      style={{
        paddingBottom: 'calc(9px + env(safe-area-inset-bottom))',
        boxShadow: '0 -4px 20px rgba(0,0,0,0.04)',
      }}
    >
      {TABS.map((tab) => {
        const isActive = active === tab.key;
        const tone = isActive ? 'text-foreground' : 'text-muted-foreground';
        return (
          <Link
            key={tab.key}
            href={tab.href}
            aria-current={isActive ? 'page' : undefined}
            className="flex flex-1 flex-col items-center gap-1 no-underline transition-opacity active:opacity-60"
          >
            <span aria-hidden className={`text-[21px] leading-none ${tone}`}>
              {tab.icon}
            </span>
            <span className={`text-[10px] font-semibold tracking-[0.01em] ${tone}`}>{tab.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
