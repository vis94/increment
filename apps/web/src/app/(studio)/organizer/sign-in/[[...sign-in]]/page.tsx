import Link from 'next/link';
import { isClerkConfigured } from '@/lib/clerk';
import { StudioBrandPanel } from '../../../_components/brand-panel';
import { OrganizerSignIn } from '../../../_components/auth-form';

// Organizer sign-in (dark Studio surface). Split screen: brand/pitch panel + Clerk sign-in form.
// Catch-all route so Clerk's sub-steps (factor-two, SSO callback) resolve under /organizer/sign-in.
export const dynamic = 'force-dynamic';

export default function OrganizerSignInPage() {
  return (
    <div className="flex min-h-screen">
      <StudioBrandPanel />

      <div className="flex flex-1 items-center justify-center px-6 py-12 sm:px-12">
        <div className="w-full max-w-[420px]">
          <div className="mb-3.5 font-mono text-xs font-medium uppercase tracking-[0.12em] text-muted-foreground">
            Sign in
          </div>
          <h2 className="mb-2.5 text-[34px] font-extrabold tracking-[-0.03em] text-foreground">
            Welcome back.
          </h2>
          <p className="mb-8 text-[15px] text-muted-foreground">
            Sign in to your organizer account to manage your events.
          </p>

          {isClerkConfigured() ? <OrganizerSignIn /> : <NotConfigured />}

          <p className="mt-7 text-center text-sm text-muted-foreground">
            New to Increment?{' '}
            <Link
              href="/organizer/sign-up"
              className="font-bold text-accent no-underline hover:opacity-80"
            >
              Start selling tickets →
            </Link>
          </p>
          <div className="mt-9 text-center font-mono text-[11px] tracking-[0.04em] text-muted-foreground">
            Looking for tickets you bought?{' '}
            <Link href="/" className="text-foreground/80 no-underline hover:text-foreground">
              Attendee sign in
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}

function NotConfigured() {
  return (
    <div className="rounded-xl border border-border bg-card p-5 text-sm text-muted-foreground">
      Sign-in isn’t configured in this environment yet — set the Clerk keys to enable it.
    </div>
  );
}
