import type { Metadata } from 'next';
import { ClerkProvider } from '@clerk/nextjs';
import { isClerkConfigured } from '@/lib/clerk';
import { Toaster } from '@/components/ui/sonner';
import { hanken, jetbrains } from '../fonts';
import '../globals.css';

// BUYER surface shell (public marketplace — Discover, event detail later, etc.). The new
// light/lime design system; each page brings its own nav/footer, so this shell only provides
// the theme wrapper + fonts + providers. Separate root layout from (legacy) (§7.1).
export const metadata: Metadata = {
  title: 'Increment — find your next event',
  description: 'Tickets to events across the country.',
};

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${hanken.variable} ${jetbrains.variable}`}>
      <body>
        <div className="theme-buyer font-sans min-h-screen bg-background text-foreground">
          {children}
        </div>
        <Toaster />
      </body>
    </html>
  );
}

export default function BuyerLayout({ children }: { children: React.ReactNode }) {
  if (!isClerkConfigured()) return <Shell>{children}</Shell>;
  return (
    <ClerkProvider>
      <Shell>{children}</Shell>
    </ClerkProvider>
  );
}
