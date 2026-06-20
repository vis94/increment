import { SetupNotice } from '@/components/SetupNotice';
import { isClerkConfigured } from '@/lib/clerk';
import { DashboardHome } from './_components/DashboardHome';

export const dynamic = 'force-dynamic';

// Studio entry. Picks up the signed-in organizer's orgs and either drops them into the first org's
// dashboard or, if they have none (or asked for ?new=1), shows org creation.
export default function StudioHomePage() {
  if (!isClerkConfigured()) return <SetupNotice />;
  return <DashboardHome />;
}
