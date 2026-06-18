'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { SignedIn, SignedOut, SignInButton } from '@clerk/nextjs';
import { useApi } from '@/lib/useApi';

interface AcceptResult {
  organizationId: string;
  roleKey: string;
  alreadyMember: boolean;
}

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

  if (!token) return <p className="error">This invitation link is missing its token.</p>;

  return (
    <div className="card" style={{ maxWidth: 480 }}>
      <h1 style={{ marginTop: 0 }}>Accept your invitation</h1>
      <SignedOut>
        <p className="muted">Sign in with the email address your invitation was sent to, then accept.</p>
        <SignInButton mode="modal">
          <button className="btn">Sign in to continue</button>
        </SignInButton>
      </SignedOut>
      <SignedIn>
        {result ? (
          <>
            <p className="success">
              You&apos;ve joined the organization{result.alreadyMember ? ' (you were already a member)' : ''}.
            </p>
            <Link href="/dashboard" className="btn">
              Go to the dashboard →
            </Link>
          </>
        ) : (
          <>
            {error && <p className="error">{error}</p>}
            <p className="muted">
              You must be signed in with the invited email address. If you used a different account,
              sign out and sign back in with the right one.
            </p>
            <button className="btn" disabled={busy} onClick={accept}>
              {busy ? 'Accepting…' : 'Accept invitation'}
            </button>
          </>
        )}
      </SignedIn>
    </div>
  );
}
