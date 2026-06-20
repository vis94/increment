'use client';

import Link from 'next/link';
import { SignedIn, SignedOut, SignInButton, UserButton } from '@clerk/nextjs';

// Attendee auth controls for the buyer nav. One Clerk identity; this is the ATTENDEE surface, so
// it only ever shows attendee actions (sign in / my tickets / account). The crossover to the
// organizer Studio is the separate "Sell Tickets" entry in the nav — the surfaces don't overlap.
export function BuyerAuthControls() {
  return (
    <>
      <SignedOut>
        <SignInButton mode="modal">
          <button className="text-[15px] font-semibold text-foreground transition-opacity hover:opacity-70">
            Sign In
          </button>
        </SignInButton>
      </SignedOut>
      <SignedIn>
        <Link
          href="/account"
          className="hidden text-[15px] font-medium text-foreground no-underline hover:opacity-70 sm:inline"
        >
          My tickets
        </Link>
        <UserButton afterSignOutUrl="/" />
      </SignedIn>
    </>
  );
}
