'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useClerk, useUser } from '@clerk/nextjs';
import { ArrowUpRight, ChevronDown, LogOut, UserCog } from 'lucide-react';
import { cn } from '@/lib/utils';

// Explicit, labeled account control for the Studio (organizer) surface. Clerk's bare <UserButton>
// avatar wasn't discoverable as "sign in/out", so this wraps useClerk()/useUser() in a clear menu:
// who you're signed in as, Manage account, Back to the attendee site, and Sign out. Used in both the
// sidebar footer and the org-bootstrap page (which previously had no sign-out at all).
export function StudioAccountMenu({ variant = 'sidebar' }: { variant?: 'sidebar' | 'bar' }) {
  const { user } = useUser();
  const { signOut, openUserProfile } = useClerk();
  const router = useRouter();
  const [open, setOpen] = useState(false);

  const email = user?.primaryEmailAddress?.emailAddress ?? user?.username ?? 'Account';
  const initial = (email[0] ?? '?').toUpperCase();

  function close() {
    setOpen(false);
  }

  return (
    <div className={cn('relative', variant === 'sidebar' && 'w-full')}>
      {open && <div className="fixed inset-0 z-30" onClick={close} />}

      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={cn(
          'flex items-center gap-2.5 rounded-[10px] text-left',
          variant === 'sidebar'
            ? 'w-full px-1 py-1 hover:bg-secondary'
            : 'border border-border bg-card px-3 py-2 hover:border-text-dim',
        )}
      >
        <span className="flex h-8 w-8 flex-none items-center justify-center rounded-full bg-primary/20 text-sm font-bold text-primary">
          {initial}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-semibold">{email}</span>
          <span className="block text-[11px] text-text-dim">Organizer · manage account</span>
        </span>
        <ChevronDown className="h-4 w-4 flex-none text-text-dim" />
      </button>

      {open && (
        <div
          className={cn(
            'absolute z-40 w-[210px] overflow-hidden rounded-xl border border-border bg-popover shadow-xl',
            variant === 'sidebar' ? 'bottom-[calc(100%+8px)] left-0' : 'right-0 top-[calc(100%+8px)]',
          )}
        >
          <button
            onClick={() => {
              close();
              openUserProfile();
            }}
            className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-sm hover:bg-secondary"
          >
            <UserCog className="h-4 w-4 text-text-dim" /> Manage account
          </button>
          <button
            onClick={() => {
              close();
              router.push('/');
            }}
            className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-sm hover:bg-secondary"
          >
            <ArrowUpRight className="h-4 w-4 text-text-dim" /> Back to attendee site
          </button>
          <button
            onClick={() => {
              close();
              void signOut({ redirectUrl: '/' });
            }}
            className="flex w-full items-center gap-2.5 border-t border-border px-3.5 py-2.5 text-left text-sm text-destructive hover:bg-destructive/10"
          >
            <LogOut className="h-4 w-4" /> Sign out
          </button>
        </div>
      )}
    </div>
  );
}
