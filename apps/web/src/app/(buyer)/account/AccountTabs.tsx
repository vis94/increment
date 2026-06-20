'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useUser } from '@clerk/nextjs';
import { cn } from '@/lib/utils';

const TABS = [
  { href: '/account', label: 'Orders' },
  { href: '/account/tickets', label: 'Tickets' },
  { href: '/account/profile', label: 'Profile' },
];

// Underline tab nav for the attendee account surface (buyer design system).
export function AccountTabs() {
  const pathname = usePathname() ?? '/account';
  return (
    <div className="flex gap-6 border-b border-border">
      {TABS.map((t) => {
        const active = pathname === t.href;
        return (
          <Link
            key={t.href}
            href={t.href}
            className={cn(
              'relative -mb-px py-3 text-[15px] font-medium transition-colors',
              active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {t.label}
            {active && <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-foreground" />}
          </Link>
        );
      })}
    </div>
  );
}

// Account page header: title + signed-in email + tabs. Used by every account screen so the
// surface is consistent. Mounted only under ClerkProvider (account pages gate on Clerk), so the
// hook is safe.
export function AccountHeader() {
  const { user } = useUser();
  const email = user?.primaryEmailAddress?.emailAddress;
  return (
    <div className="mb-8">
      <h1 className="text-3xl font-extrabold tracking-[-0.02em] sm:text-4xl">Your account</h1>
      {email && <p className="mt-1.5 text-sm text-muted-foreground">{email}</p>}
      <div className="mt-6">
        <AccountTabs />
      </div>
    </div>
  );
}
