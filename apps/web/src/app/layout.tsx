import type { Metadata } from 'next';
import { ClerkProvider } from '@clerk/nextjs';
import { isClerkConfigured } from '@/lib/clerk';
import { SiteNav } from './SiteNav';
import './globals.css';

export const metadata: Metadata = {
  title: 'Increment — find your next event',
  description: 'Tickets to events across the country.',
};

function Shell({ children, clerkEnabled }: { children: React.ReactNode; clerkEnabled: boolean }) {
  return (
    <html lang="en">
      <body>
        <SiteNav clerkEnabled={clerkEnabled} />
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
