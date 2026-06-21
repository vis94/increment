import type { Metadata } from 'next';
import Link from 'next/link';
import { ClerkProvider, UserButton } from '@clerk/nextjs';
import { isClerkConfigured } from '@/lib/clerk';
import { ServiceWorkerGuard } from '@/components/ServiceWorkerGuard';
import { hanken, jetbrains } from '../fonts';
import '../globals.css';

// Platform-admin surface — dark (.theme-studio), its own root layout with a slim ops topbar. Needs
// Clerk (platform-admin auth); the API enforces the real platform-scoped permissions on every call.
export const metadata: Metadata = { title: 'Platform admin · Increment' };

function Shell({ children, clerk }: { children: React.ReactNode; clerk: boolean }) {
  return (
    <html lang="en" className={`${hanken.variable} ${jetbrains.variable}`}>
      <body>
        <div className="theme-studio font-sans min-h-screen bg-background text-foreground">
          <header className="flex items-center justify-between border-b border-border px-6 py-4">
            <div className="flex items-center gap-2.5">
              <span className="flex items-end gap-[3px]" aria-hidden>
                <span className="w-1 rounded-[1px] bg-[oklch(0.7_0.01_260)]" style={{ height: 8 }} />
                <span className="w-1 rounded-[1px] bg-[oklch(0.7_0.01_260)]" style={{ height: 13 }} />
                <span className="w-1 rounded-[1px] bg-primary" style={{ height: 18 }} />
              </span>
              <span className="text-base font-extrabold tracking-[-0.02em]">Increment</span>
              <span className="rounded-[5px] border border-destructive/40 px-1.5 py-0.5 font-mono text-[9px] font-medium uppercase tracking-[0.1em] text-destructive">
                Platform Admin
              </span>
            </div>
            <div className="flex items-center gap-4">
              <Link href="/" className="text-sm font-medium text-muted-foreground hover:text-foreground">
                Back to site
              </Link>
              {clerk && <UserButton afterSignOutUrl="/" />}
            </div>
          </header>
          <main className="mx-auto max-w-[1100px] px-6 py-8">{children}</main>
        </div>
        <ServiceWorkerGuard />
      </body>
    </html>
  );
}

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  if (!isClerkConfigured()) return <Shell clerk={false}>{children}</Shell>;
  return (
    <ClerkProvider>
      <Shell clerk>{children}</Shell>
    </ClerkProvider>
  );
}
