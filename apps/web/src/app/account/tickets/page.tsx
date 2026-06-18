import { SetupNotice } from '@/components/SetupNotice';
import { isClerkConfigured } from '@/lib/clerk';
import { TicketsList } from './TicketsList';

export const dynamic = 'force-dynamic';

export default function TicketsPage() {
  if (!isClerkConfigured()) return <SetupNotice />;
  return <TicketsList />;
}
