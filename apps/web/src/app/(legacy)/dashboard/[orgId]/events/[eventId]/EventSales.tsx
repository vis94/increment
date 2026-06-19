'use client';

import { useCallback, useEffect, useState } from 'react';
import { useApi } from '@/lib/useApi';
import { formatCents } from '@/lib/money';

interface SalesReport {
  ordersCount: number;
  grossSalesCents: number;
  taxCollectedCents: number;
  platformFeesCents: number;
  totalChargedCents: number;
  refundedCents: number;
  netCollectedCents: number;
}

interface OrderRow {
  id: string;
  status: string;
  amountCents: number;
  refundedCents: number;
  refundable: boolean;
  buyerEmail: string | null;
  createdAt: string | null;
}

// Organizer sales report + orders with per-order refund (Phase 5). Money is server-computed
// (INV-5); the refund button hits POST /orders/:id/refund (refund:issue), which revokes tickets.
export function EventSales({ orgId, eventId }: { orgId: string; eventId: string }) {
  const api = useApi();
  const [report, setReport] = useState<SalesReport | null>(null);
  const [orders, setOrders] = useState<OrderRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    Promise.all([
      api<SalesReport>('GET', `/orgs/${orgId}/reports/sales?eventId=${eventId}`),
      api<OrderRow[]>('GET', `/orgs/${orgId}/orders?eventId=${eventId}`),
    ])
      .then(([r, o]) => {
        setReport(r);
        setOrders(o);
      })
      .catch((e) => setError((e as Error).message));
  }, [api, orgId, eventId]);

  useEffect(() => {
    load();
  }, [load]);

  async function refund(id: string) {
    if (!window.confirm('Refund this order in full? This returns the buyer’s money and revokes their tickets.')) return;
    setBusyId(id);
    setError(null);
    try {
      await api('POST', `/orgs/${orgId}/orders/${id}/refund`, { reason: 'organizer refund' });
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  const stat = (label: string, cents: number) => (
    <div style={{ minWidth: '8rem' }}>
      <div className="muted" style={{ fontSize: '0.8rem' }}>{label}</div>
      <strong>{formatCents(cents)}</strong>
    </div>
  );

  return (
    <div className="card">
      <h3 style={{ marginTop: 0 }}>Sales &amp; orders</h3>
      {error && <p className="error">{error}</p>}
      {!report || !orders ? (
        <p className="muted">Loading…</p>
      ) : (
        <>
          <div className="row" style={{ flexWrap: 'wrap', gap: '1rem' }}>
            {stat('Gross sales', report.grossSalesCents)}
            {stat('Tax collected', report.taxCollectedCents)}
            {stat('Platform fees', report.platformFeesCents)}
            {stat('Total charged', report.totalChargedCents)}
            {stat('Refunded', report.refundedCents)}
            {stat('Net collected', report.netCollectedCents)}
          </div>
          <p className="muted" style={{ marginTop: '0.75rem' }}>
            {report.ordersCount} order{report.ordersCount === 1 ? '' : 's'}.
          </p>

          {orders.length === 0 ? (
            <p className="muted">No orders yet.</p>
          ) : (
            <div style={{ marginTop: '0.5rem' }}>
              {orders.map((o) => (
                <div
                  key={o.id}
                  className="row"
                  style={{ alignItems: 'center', borderTop: '1px solid var(--border)', padding: '0.5rem 0' }}
                >
                  <div style={{ flex: 2 }}>{o.buyerEmail ?? 'guest'}</div>
                  <span className={`badge ${o.status === 'PAID' ? 'live' : ''}`} style={{ flex: 1 }}>
                    {o.status}
                  </span>
                  <div style={{ flex: 1 }}>
                    {formatCents(o.amountCents)}
                    {o.refundedCents > 0 && (
                      <span className="muted"> (−{formatCents(o.refundedCents)})</span>
                    )}
                  </div>
                  <div style={{ flex: 1, textAlign: 'right' }}>
                    {o.refundable && (
                      <button className="btn secondary" disabled={busyId === o.id} onClick={() => refund(o.id)}>
                        {busyId === o.id ? 'Refunding…' : 'Refund'}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
