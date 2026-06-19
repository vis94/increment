import type { Metadata } from 'next';
import { ClerkProvider } from '@clerk/nextjs';
import { isClerkConfigured } from '@/lib/clerk';
import { Toaster } from '@/components/ui/sonner';
import { hanken, jetbrains } from '../fonts';
import { SiteNav } from './SiteNav';
import '../globals.css';

// LEGACY surface shell (organizer dashboard, admin, account, scan, invite, checkout, event
// detail). Kept on the original plain-CSS chrome (SiteNav + .container) until each surface is
// migrated to the new design system. This is a separate root layout from the (buyer) group
// (§7.1 surface separation) — route groups don't change URLs.
export const metadata: Metadata = {
  title: 'Increment',
  description: 'Tickets to events across the country.',
};

function Shell({ children, clerkEnabled }: { children: React.ReactNode; clerkEnabled: boolean }) {
  return (
    <html lang="en" className={`${hanken.variable} ${jetbrains.variable}`}>
      <body>
        <SiteNav clerkEnabled={clerkEnabled} />
        <main className="container">{children}</main>
        <Toaster />
      </body>
    </html>
  );
}

export default function LegacyLayout({ children }: { children: React.ReactNode }) {
  const clerkEnabled = isClerkConfigured();
  if (!clerkEnabled) return <Shell clerkEnabled={false}>{children}</Shell>;
  return (
    <ClerkProvider>
      <Shell clerkEnabled>{children}</Shell>
    </ClerkProvider>
  );
}
