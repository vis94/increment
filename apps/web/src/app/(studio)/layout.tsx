import type { Metadata } from 'next';
import { ClerkProvider } from '@clerk/nextjs';
import { isClerkConfigured } from '@/lib/clerk';
import { ServiceWorkerGuard } from '@/components/ServiceWorkerGuard';
import { hanken, jetbrains } from '../fonts';
import '../globals.css';

// Organizer "Studio" surface — DARK, a distinct feel from the light attendee site (same lime brand
// accent). Its own root layout (one identity, two surfaces). No shared chrome with the buyer side.
export const metadata: Metadata = {
  title: 'Increment for organizers',
  description: 'Publish events, track sales, manage entry, and get paid — all in one place.',
};

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${hanken.variable} ${jetbrains.variable}`}>
      <body>
        <div className="theme-studio font-sans min-h-screen bg-background text-foreground">
          {children}
        </div>
        <ServiceWorkerGuard />
      </body>
    </html>
  );
}

export default function StudioLayout({ children }: { children: React.ReactNode }) {
  if (!isClerkConfigured()) return <Shell>{children}</Shell>;
  return (
    <ClerkProvider>
      <Shell>{children}</Shell>
    </ClerkProvider>
  );
}
