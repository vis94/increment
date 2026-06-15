import { SetupNotice } from '@/components/SetupNotice';
import { isClerkConfigured } from '@/lib/clerk';
import { EventEditor } from './EventEditor';

export const dynamic = 'force-dynamic';

export default async function EventEditorPage({
  params,
}: {
  params: Promise<{ orgId: string; eventId: string }>;
}) {
  if (!isClerkConfigured()) return <SetupNotice />;
  const { orgId, eventId } = await params;
  return <EventEditor orgId={orgId} eventId={eventId} />;
}
