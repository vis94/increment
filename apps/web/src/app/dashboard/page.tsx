import { SetupNotice } from '@/components/SetupNotice';
import { isClerkConfigured } from '@/lib/clerk';
import { OrgList } from './OrgList';

// Server gate: only mount the Clerk-dependent client UI when Clerk is fully configured (so it
// always runs inside a real ClerkProvider); otherwise show the setup notice. Reading env makes
// this dynamic, which is correct — the dashboard is never a static page.
export const dynamic = 'force-dynamic';

export default function DashboardPage() {
  if (!isClerkConfigured()) return <SetupNotice />;
  return <OrgList />;
}
