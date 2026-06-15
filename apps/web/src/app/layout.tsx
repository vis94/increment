import type { Metadata } from 'next';
import Link from 'next/link';
import { ClerkProvider, SignedIn, SignedOut, SignInButton, UserButton } from '@clerk/nextjs';
import { isClerkConfigured } from '@/lib/clerk';
import './globals.css';

export const metadata: Metadata = {
  title: 'Increment — find your next event',
  description: 'Tickets to events across the country.',
};

function Shell({ children, clerkEnabled }: { children: React.ReactNode; clerkEnabled: boolean }) {
  return (
    <html lang="en">
      <body>
        <nav className="nav">
          <Link href="/" className="brand">
            Increment
          </Link>
          <div className="links">
            <Link href="/">Events</Link>
            <Link href="/dashboard">Organizer dashboard</Link>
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
        <main className="container">{children}</main>
      </body>
    </html>
  );
}

// Buyer pages must work with NO auth configured (guest checkout, §4.2), so ClerkProvider only
// wraps the app when Clerk is fully configured; otherwise the buyer flow is untouched and
// /dashboard shows a setup notice instead of crashing.
export default function RootLayout({ children }: { children: React.ReactNode }) {
  const clerkEnabled = isClerkConfigured();
  if (!clerkEnabled) return <Shell clerkEnabled={false}>{children}</Shell>;
  return (
    <ClerkProvider>
      <Shell clerkEnabled>{children}</Shell>
    </ClerkProvider>
  );
}
