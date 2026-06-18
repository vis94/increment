'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
/* eslint-disable @next/next/no-img-element */
import { useApi } from '@/lib/useApi';
import { formatEventTime, type MyTicket } from '@/lib/types';
import { AccountTabs } from '../AccountTabs';

// The attendee's issued tickets with scannable QR codes (GET /me/tickets). The QR is a server-
// rendered data URL — show it at the door, same code as the email attachment.
export function TicketsList() {
  const api = useApi();
  const [tickets, setTickets] = useState<MyTicket[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<MyTicket[]>('GET', '/me/tickets')
      .then(setTickets)
      .catch((e) => setError((e as Error).message));
  }, [api]);

  return (
    <>
      <h1>My account</h1>
      <AccountTabs />
      <h2>Tickets</h2>
      {error && <p className="error">{error}</p>}
      {!tickets ? (
        <p className="muted">Loading…</p>
      ) : tickets.length === 0 ? (
        <p className="muted">
          No tickets yet. <Link href="/">Browse events →</Link>
        </p>
      ) : (
        tickets.map((t) => (
          <div key={t.id} className="card" style={{ display: 'flex', gap: 16, alignItems: 'center' }}>
            <div style={{ flex: 1 }}>
              <strong>{t.eventTitle ?? 'Event'}</strong>
              <div className="muted">{formatEventTime(t.eventStartsAt, null)}</div>
              <div className="muted">{t.ticketTypeName ?? 'Ticket'}</div>
              <span className="badge" style={{ marginTop: 6, display: 'inline-block' }}>
                {t.status.toLowerCase()}
              </span>
            </div>
            {t.qrDataUrl ? (
              <img src={t.qrDataUrl} alt="Ticket QR code" width={120} height={120} style={{ borderRadius: 8 }} />
            ) : (
              <span className="muted" style={{ width: 120, textAlign: 'center' }}>
                {t.status === 'REVOKED' ? 'Revoked' : 'No QR'}
              </span>
            )}
          </div>
        ))
      )}
    </>
  );
}
