import { SetupNotice } from '@/components/SetupNotice';
import { isClerkConfigured } from '@/lib/clerk';
import { EventList } from './EventList';
import { PaymentsPanel } from './PaymentsPanel';

export const dynamic = 'force-dynamic';

export default async function OrgEventsPage({ params }: { params: Promise<{ orgId: string }> }) {
  if (!isClerkConfigured()) return <SetupNotice />;
  const { orgId } = await params;
  return (
    <>
      <PaymentsPanel orgId={orgId} />
      <EventList orgId={orgId} />
    </>
  );
}
