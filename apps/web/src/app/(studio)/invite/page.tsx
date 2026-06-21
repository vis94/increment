import { SetupNotice } from '@/components/SetupNotice';
import { isClerkConfigured } from '@/lib/clerk';
import { AcceptInvite } from './AcceptInvite';

// Organizer team-invite claim (Phase 6). Lives on the organizer Studio surface (dark) — accepting
// an invite makes you part of an org. Server-gates Clerk; the API binds the membership by the
// invited email (§4.2/INV-7). Route /invite unchanged.
export const dynamic = 'force-dynamic';

export default function InvitePage() {
  if (!isClerkConfigured()) return <SetupNotice />;
  return <AcceptInvite />;
}
