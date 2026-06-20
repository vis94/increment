'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useApi } from '@/lib/useApi';
import { formatCents } from '@/lib/money';
import { formatEventTime, type MyOrder } from '@/lib/types';
import { AccountTabs } from './AccountTabs';

// The attendee's purchase history (GET /me/orders — scoped to the logged-in buyer). Rendered only
// when Clerk is configured (the server page gates), so useApi()/useAuth() run inside ClerkProvider.
export function MyTickets() {
  const api = useApi();
  const [orders, setOrders] = useState<MyOrder[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<MyOrder[]>('GET', '/me/orders')
      .then(setOrders)
      .catch((e) => setError((e as Error).message));
  }, [api]);

  return (
    <>
      <h1>My account</h1>
      <AccountTabs />
      <h2>Orders</h2>
      {error && <p className="error">{error}</p>}
      {!orders ? (
        <p className="muted">Loading…</p>
      ) : orders.length === 0 ? (
        <p className="muted">
          No tickets yet. <Link href="/">Browse events →</Link>
        </p>
      ) : (
        orders.map((o) => (
          <div key={o.id} className="card">
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
              <strong style={{ flex: 1 }}>{o.eventTitle ?? 'Event'}</strong>
              <span className="badge">{o.status.replace(/_/g, ' ').toLowerCase()}</span>
            </div>
            <div className="muted">{formatEventTime(o.eventStartsAt, null)}</div>
            <div className="price-row" style={{ marginTop: 8 }}>
              <span>Paid</span>
              <strong>{formatCents(o.amountCents, o.currency)}</strong>
            </div>
            {o.refundedCents > 0 && (
              <div className="price-row">
                <span className="muted">Refunded</span>
                <span className="muted">−{formatCents(o.refundedCents, o.currency)}</span>
              </div>
            )}
            <div className="muted" style={{ fontSize: 13, marginTop: 8 }}>
              Order {o.id.slice(0, 8)} · tickets were emailed to you with QR codes.
            </div>
          </div>
        ))
      )}
    </>
  );
}
