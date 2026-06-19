import { Suspense } from 'react';
import { SetupNotice } from '@/components/SetupNotice';
import { isClerkConfigured } from '@/lib/clerk';
import { AcceptInvite } from './AcceptInvite';

// Invitation claim landing (Phase 6) — the target of the emailed ${WEB_APP_URL}/invite?token=…
// link. Not session-protected: a brand-new invitee signs in/up via the in-page modal (preserving
// the token in the URL), then accepts. The API binds the membership only if the signed-in email
// matches the invite.
export const dynamic = 'force-dynamic';

export default function InvitePage() {
  if (!isClerkConfigured()) return <SetupNotice />;
  return (
    <Suspense fallback={<p className="muted">Loading…</p>}>
      <AcceptInvite />
    </Suspense>
  );
}
