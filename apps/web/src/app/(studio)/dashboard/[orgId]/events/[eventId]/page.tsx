import { EventDetailClient } from '../../../_components/EventDetailClient';

export const dynamic = 'force-dynamic';

export default async function EventDetailPage({
  params,
}: {
  params: Promise<{ orgId: string; eventId: string }>;
}) {
  const { orgId, eventId } = await params;
  return <EventDetailClient orgId={orgId} eventId={eventId} />;
}
