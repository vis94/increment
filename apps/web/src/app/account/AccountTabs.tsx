'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const TABS = [
  { href: '/account', label: 'Orders' },
  { href: '/account/tickets', label: 'Tickets' },
  { href: '/account/profile', label: 'Profile' },
];

// Sub-navigation for the attendee account surface. Kept separate from the organizer dashboard.
export function AccountTabs() {
  const pathname = usePathname() ?? '/account';
  return (
    <div className="links" style={{ gap: 16, margin: '0 0 1rem', borderBottom: '1px solid var(--border)', paddingBottom: 8 }}>
      {TABS.map((t) => {
        const active = pathname === t.href;
        return (
          <Link key={t.href} href={t.href} style={{ fontWeight: active ? 700 : 400 }}>
            {t.label}
          </Link>
        );
      })}
    </div>
  );
}
