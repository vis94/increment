'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  ArrowUpRight,
  BarChart3,
  CalendarDays,
  ChevronDown,
  CreditCard,
  LayoutDashboard,
  LifeBuoy,
  Lock,
  Settings,
  Tag,
  Users,
} from 'lucide-react';
import { UserButton } from '@clerk/nextjs';
import { useApi } from '@/lib/useApi';
import type { Me } from '@/lib/types';
import { cn } from '@/lib/utils';

// The Studio app shell — dark sidebar (logo + org switcher + nav + user footer) and a topbar. Wraps
// every /dashboard/:orgId section. One identity, two surfaces: the "Back to site" link is the only
// crossover to the attendee site. Active section comes from the pathname.

type NavItem = { href: string; label: string; icon: typeof LayoutDashboard; soon?: boolean };

const NAV: { label?: string; items: NavItem[] }[] = [
  {
    items: [
      { href: '', label: 'Overview', icon: LayoutDashboard },
      { href: '/events', label: 'Events', icon: CalendarDays },
      { href: '/orders', label: 'Orders & support', icon: LifeBuoy },
      { href: '/reporting', label: 'Reporting', icon: BarChart3 },
      { href: '/payouts', label: 'Payouts', icon: CreditCard },
    ],
  },
  {
    label: 'Organization',
    items: [
      { href: '/team', label: 'Team', icon: Users },
      { href: '/settings', label: 'Settings', icon: Settings },
    ],
  },
  {
    label: 'Coming in v2',
    items: [
      { href: '/promos', label: 'Promos', icon: Tag, soon: true },
      { href: '/analytics', label: 'Analytics', icon: BarChart3, soon: true },
    ],
  },
];

function LogoMark() {
  return (
    <span className="flex items-end gap-[3px]" aria-hidden>
      <span className="w-1 rounded-[1px] bg-[oklch(0.7_0.01_260)]" style={{ height: 8 }} />
      <span className="w-1 rounded-[1px] bg-[oklch(0.7_0.01_260)]" style={{ height: 14 }} />
      <span className="w-1 rounded-[1px] bg-primary" style={{ height: 20 }} />
    </span>
  );
}

// Persistent dashboard frame: the sidebar (in the layout) never remounts on navigation; each page
// renders its own <Topbar>. Wrap the two together for a section.
export function StudioSidebar({ orgId }: { orgId: string }) {
  const api = useApi();
  const pathname = usePathname() ?? '';
  const [me, setMe] = useState<Me | null>(null);

  useEffect(() => {
    api<Me>('GET', '/me')
      .then(setMe)
      .catch(() => {});
  }, [api]);

  const activeOrg = me?.organizations.find((o) => o.id === orgId) ?? null;
  const base = `/dashboard/${orgId}`;

  function isActive(href: string) {
    const full = `${base}${href}`;
    if (href === '') return pathname === base || pathname === `${base}/`;
    return pathname === full || pathname.startsWith(`${full}/`);
  }

  return (
    <aside className="flex w-[248px] flex-none flex-col border-r border-border bg-[oklch(0.14_0.008_260)] p-[22px_16px]">
        <div className="flex items-center gap-2.5 px-2 pb-[18px] pt-1.5">
          <LogoMark />
          <span className="text-lg font-extrabold tracking-[-0.02em]">Increment</span>
          <span className="rounded-[5px] border border-primary/40 px-1.5 py-0.5 font-mono text-[9px] font-medium uppercase tracking-[0.1em] text-primary">
            Studio
          </span>
        </div>

        <OrgSwitcher me={me} activeOrg={activeOrg} />

        <nav className="flex flex-col gap-0.5">
          {NAV.map((group, gi) => (
            <div key={gi} className="flex flex-col gap-0.5">
              {group.label && (
                <div className="px-3 pb-1.5 pt-4 font-mono text-[10px] uppercase tracking-[0.1em] text-text-dim">
                  {group.label}
                </div>
              )}
              {group.items.map((item) => {
                const Icon = item.icon;
                const active = !item.soon && isActive(item.href);
                const content = (
                  <>
                    <Icon
                      className={cn('h-[18px] w-[18px]', active ? 'text-primary' : 'text-text-dim')}
                    />
                    <span className="flex-1">{item.label}</span>
                    {item.soon && <Lock className="h-3.5 w-3.5 text-text-dim" />}
                  </>
                );
                const cls = cn(
                  'flex items-center gap-[11px] rounded-[9px] px-3 py-2.5 text-sm font-medium',
                  item.soon
                    ? 'cursor-not-allowed text-text-dim'
                    : active
                      ? 'bg-primary/10 text-foreground'
                      : 'text-muted-foreground hover:bg-secondary hover:text-foreground',
                );
                return item.soon ? (
                  <span key={item.label} className={cls} title="Available in a future version">
                    {content}
                  </span>
                ) : (
                  <Link key={item.label} href={`${base}${item.href}`} className={cls}>
                    {content}
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="mt-auto flex items-center gap-2.5 border-t border-border pt-3.5">
          <UserButton afterSignOutUrl="/" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-semibold">{me?.email ?? '—'}</div>
            <div className="text-[11px] text-text-dim">
              {me?.isPlatformAdmin ? 'Platform admin' : 'Organizer'}
            </div>
          </div>
          <Link href="/" title="Back to site" className="text-text-dim hover:text-foreground">
            <ArrowUpRight className="h-[17px] w-[17px]" />
          </Link>
        </div>
    </aside>
  );
}

// Per-page topbar (title + optional action). Pairs with StudioSidebar; the page body follows it.
export function Topbar({ title, action }: { title: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between border-b border-border px-8 py-[22px]">
      <h1 className="text-2xl font-extrabold tracking-[-0.02em]">{title}</h1>
      {action}
    </div>
  );
}

// Standard page body padding. Use directly under <Topbar>.
export function PageBody({ children }: { children: React.ReactNode }) {
  return <div className="px-8 py-6">{children}</div>;
}

function OrgSwitcher({ me, activeOrg }: { me: Me | null; activeOrg: Me['organizations'][number] | null }) {
  const [open, setOpen] = useState(false);
  const orgs = me?.organizations ?? [];

  return (
    <div className="relative mb-[18px]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 rounded-[10px] border border-border bg-card px-3 py-2.5 text-left"
      >
        <span className="min-w-0">
          <span className="block truncate text-sm font-semibold">
            {activeOrg?.name ?? 'Select organization'}
          </span>
          <span className="block truncate text-[11px] text-text-dim">
            {activeOrg ? `/${activeOrg.slug}` : '—'}
          </span>
        </span>
        <ChevronDown className="h-4 w-4 flex-none text-text-dim" />
      </button>

      {open && (
        <div className="absolute left-0 right-0 top-[calc(100%+6px)] z-20 overflow-hidden rounded-[10px] border border-border bg-popover shadow-xl">
          {orgs.map((o) => (
            <Link
              key={o.id}
              href={`/dashboard/${o.id}`}
              onClick={() => setOpen(false)}
              className={cn(
                'block px-3 py-2.5 text-sm hover:bg-secondary',
                o.id === activeOrg?.id && 'bg-secondary',
              )}
            >
              <span className="block font-medium">{o.name}</span>
              <span className="block text-[11px] text-text-dim">/{o.slug}</span>
            </Link>
          ))}
          <Link
            href="/dashboard?new=1"
            onClick={() => setOpen(false)}
            className="block border-t border-border px-3 py-2.5 text-sm font-semibold text-primary hover:bg-secondary"
          >
            + New organization
          </Link>
        </div>
      )}
    </div>
  );
}
