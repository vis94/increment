'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { SignedIn, SignedOut, SignInButton, UserButton } from '@clerk/nextjs';

// One Clerk identity, two non-overlapping surfaces (Phase 6, §4.1/§4.2): the public/attendee main
// site and the organizer dashboard. The nav is context-aware — the main site never shows organizer
// chrome, and a "context switch" link crosses between them (like Eventbrite's Browsing ⇄ Organizing).
// Being both a buyer and an organizer is allowed; the separation is contextual, not account-type.
export function SiteNav({ clerkEnabled }: { clerkEnabled: boolean }) {
  const pathname = usePathname() ?? '/';
  const organizing = pathname.startsWith('/dashboard');

  return (
    <nav className="nav">
      <Link href={organizing ? '/dashboard' : '/'} className="brand">
        Increment
        {organizing && (
          <span className="badge" style={{ marginLeft: 8, verticalAlign: 'middle' }}>
            Organizer
          </span>
        )}
      </Link>
      <div className="links">
        {organizing ? (
          <>
            <Link href="/dashboard">Dashboard</Link>
            <Link href="/">← Browse events</Link>
          </>
        ) : (
          <>
            <Link href="/">Events</Link>
            {clerkEnabled && (
              <SignedIn>
                <Link href="/account">My tickets</Link>
                <Link href="/dashboard">Organizing →</Link>
              </SignedIn>
            )}
          </>
        )}
        {clerkEnabled && (
          <>
            <SignedOut>
              <SignInButton mode="modal">
                <button className="btn secondary">Sign in</button>
              </SignInButton>
            </SignedOut>
            <SignedIn>
              <UserButton />
            </SignedIn>
          </>
        )}
      </div>
    </nav>
  );
}
