'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { SignedIn, SignedOut, SignInButton } from '@clerk/nextjs';
import { ArrowRight, Check, Mail } from 'lucide-react';
import { useApi } from '@/lib/useApi';

interface AcceptResult {
  organizationId: string;
  roleKey: string;
  alreadyMember: boolean;
}

// Token-based org-invite claim, redesigned on the dark Studio surface. Sign in with the invited
// email, then accept — the API binds the membership (§4.2/INV-7).
export function AcceptInvite() {
  const api = useApi();
  const token = useSearchParams().get('token') ?? '';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AcceptResult | null>(null);

  async function accept() {
    setBusy(true);
    setError(null);
    try {
      setResult(await api<AcceptResult>('POST', '/invitations/accept', { token }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto flex min-h-screen max-w-[460px] flex-col justify-center px-6 py-16">
      <div className="mb-6 flex items-center gap-2.5">
        <span className="flex items-end gap-[3px]" aria-hidden>
          <span className="w-[5px] rounded-[1px] bg-[oklch(0.7_0.01_260)]" style={{ height: 10 }} />
          <span className="w-[5px] rounded-[1px] bg-[oklch(0.7_0.01_260)]" style={{ height: 16 }} />
          <span className="w-[5px] rounded-[1px] bg-primary" style={{ height: 22 }} />
        </span>
        <span className="text-xl font-extrabold tracking-[-0.02em]">Increment</span>
        <span className="rounded-[5px] border border-primary/40 px-1.5 py-0.5 font-mono text-[9px] font-medium uppercase tracking-[0.1em] text-primary">
          Studio
        </span>
      </div>

      <div className="rounded-2xl border border-border bg-card p-6">
        {!token ? (
          <p className="text-sm text-destructive">This invitation link is missing its token.</p>
        ) : (
          <>
            <h1 className="text-2xl font-extrabold tracking-[-0.02em]">You’re invited</h1>

            <SignedOut>
              <p className="mt-2 text-sm text-muted-foreground">
                Sign in with the email address your invitation was sent to, then accept to join the
                organization.
              </p>
              <SignInButton mode="modal">
                <button className="mt-5 flex h-11 w-full items-center justify-center gap-2 rounded-[10px] bg-primary text-sm font-bold text-primary-foreground transition-opacity hover:opacity-90">
                  <Mail className="size-4" /> Sign in to continue
                </button>
              </SignInButton>
            </SignedOut>

            <SignedIn>
              {result ? (
                <>
                  <div className="mt-4 flex items-center gap-2.5 rounded-xl border border-primary/30 bg-primary/10 px-4 py-3">
                    <Check className="size-5 text-primary" />
                    <span className="text-sm font-medium">
                      You’ve joined the organization
                      {result.alreadyMember ? ' (you were already a member)' : ''}.
                    </span>
                  </div>
                  <Link
                    href="/dashboard"
                    className="mt-5 flex h-11 w-full items-center justify-center gap-2 rounded-[10px] bg-primary text-sm font-bold text-primary-foreground transition-opacity hover:opacity-90"
                  >
                    Go to the dashboard <ArrowRight className="size-4" />
                  </Link>
                </>
              ) : (
                <>
                  <p className="mt-2 text-sm text-muted-foreground">
                    You must be signed in with the invited email address. If you used a different
                    account, sign out and sign back in with the right one.
                  </p>
                  {error && <p className="mt-3 text-sm text-destructive">{error}</p>}
                  <button
                    onClick={accept}
                    disabled={busy}
                    className="mt-5 flex h-11 w-full items-center justify-center rounded-[10px] bg-primary text-sm font-bold text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
                  >
                    {busy ? 'Accepting…' : 'Accept invitation'}
                  </button>
                </>
              )}
            </SignedIn>
          </>
        )}
      </div>
    </div>
  );
}
