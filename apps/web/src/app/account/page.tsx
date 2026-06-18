import { SetupNotice } from '@/components/SetupNotice';
import { isClerkConfigured } from '@/lib/clerk';
import { MyTickets } from './MyTickets';

// Registered-attendee account home (Phase 6, §4.2) — part of the main site, NOT the organizer
// dashboard. Server gate so the Clerk-dependent client UI only mounts inside a real ClerkProvider;
// the route is also session-protected in middleware.
export const dynamic = 'force-dynamic';

export default function AccountPage() {
  if (!isClerkConfigured()) return <SetupNotice />;
  return <MyTickets />;
}
