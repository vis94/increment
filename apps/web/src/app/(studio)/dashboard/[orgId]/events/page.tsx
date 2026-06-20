import { EventsClient } from '../../_components/EventsClient';

export const dynamic = 'force-dynamic';

export default async function EventsPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  return <EventsClient orgId={orgId} />;
}
