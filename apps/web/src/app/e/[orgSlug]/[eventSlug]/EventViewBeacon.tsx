'use client';

import { useEffect } from 'react';
import { trackFunnel } from '@/lib/funnel';

// Fires the top-of-funnel EVENT_VIEWED step once when a buyer lands on a public event page.
// Renders nothing — it exists only so a server component can emit a client-side funnel beacon.
export function EventViewBeacon({ eventId }: { eventId: string }) {
  useEffect(() => {
    trackFunnel(eventId, 'EVENT_VIEWED');
  }, [eventId]);
  return null;
}
