import Link from 'next/link';
import { isClerkConfigured } from '@/lib/clerk';
import { StudioBrandPanel } from '../../../_components/brand-panel';
import { OrganizerSignUp } from '../../../_components/auth-form';

// Organizer sign-up (dark Studio surface). Mirrors the sign-in page; catch-all route so Clerk's
// verification sub-steps resolve under /organizer/sign-up.
export const dynamic = 'force-dynamic';

export default function OrganizerSignUpPage() {
  return (
    <div className="flex min-h-screen">
      <StudioBrandPanel />

      <div className="flex flex-1 items-center justify-center px-6 py-12 sm:px-12">
        <div className="w-full max-w-[420px]">
          <div className="mb-3.5 font-mono text-xs font-medium uppercase tracking-[0.12em] text-muted-foreground">
            Get started
          </div>
          <h2 className="mb-2.5 text-[34px] font-extrabold tracking-[-0.03em] text-foreground">
            Start selling tickets.
          </h2>
          <p className="mb-8 text-[15px] text-muted-foreground">
            Create your organizer account to publish events and get paid.
          </p>

          {isClerkConfigured() ? <OrganizerSignUp /> : <NotConfigured />}

          <p className="mt-7 text-center text-sm text-muted-foreground">
            Already organizing?{' '}
            <Link
              href="/organizer/sign-in"
              className="font-bold text-accent no-underline hover:opacity-80"
            >
              Sign in →
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}

function NotConfigured() {
  return (
    <div className="rounded-xl border border-border bg-card p-5 text-sm text-muted-foreground">
      Sign-up isn’t configured in this environment yet — set the Clerk keys to enable it.
    </div>
  );
}
