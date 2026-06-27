import type { Metadata } from 'next';
import { ClerkProvider } from '@clerk/nextjs';
import { isClerkConfigured } from '@/lib/clerk';
import { Toaster } from '@/components/ui/sonner';
import { hanken, jetbrains } from '../fonts';
import { ServiceWorkerGuard } from '@/components/ServiceWorkerGuard';
import { BuyerFooter, BuyerNav } from './_components/site-chrome';
import { MobileTabBar } from './_components/mobile-tab-bar';
import { DemographicsOnboarding } from './_components/DemographicsOnboarding';
import '../globals.css';

// BUYER surface shell (public marketplace — Discover, event detail later, etc.). The new
// light/lime design system; each page brings its own nav/footer, so this shell only provides
// the theme wrapper + fonts + providers. Separate root layout from (legacy) (§7.1).
export const metadata: Metadata = {
  title: 'Increment — find your next event',
  description: 'Tickets to events across the country.',
};

function Shell({ children, clerkEnabled }: { children: React.ReactNode; clerkEnabled: boolean }) {
  return (
    <html lang="en" className={`${hanken.variable} ${jetbrains.variable}`}>
      <body>
        <div className="theme-buyer font-sans flex min-h-screen flex-col bg-background text-foreground">
          <BuyerNav />
          {/* Pad the bottom on mobile so the fixed tab bar never covers page content. */}
          <div className="flex-1 pb-20 md:pb-0">{children}</div>
          <BuyerFooter />
        </div>
        {/* Mobile-only bottom tab bar (app shell); the desktop nav takes over at md+. */}
        <MobileTabBar />
        {/* Post-signup demographics prompt — needs ClerkProvider (signed-in check), so only when configured. */}
        {clerkEnabled && <DemographicsOnboarding />}
        <ServiceWorkerGuard />
        <Toaster />
      </body>
    </html>
  );
}

export default function BuyerLayout({ children }: { children: React.ReactNode }) {
  if (!isClerkConfigured()) return <Shell clerkEnabled={false}>{children}</Shell>;
  return (
    <ClerkProvider>
      <Shell clerkEnabled>{children}</Shell>
    </ClerkProvider>
  );
}
