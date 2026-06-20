'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { useApi } from '@/lib/useApi';
import { formatCents } from '@/lib/money';
import type { OrganizerEvent } from '@/lib/types';
import { OrderDrawer } from './OrderDrawer';
import type { OrderRow } from './api-types';
import { Empty, Loading, PageError, Panel, Pill, Select } from './studio-ui';

const STATUSES = ['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'CANCELLED', 'PAYMENT_FAILED'];

export function OrdersClient({ orgId }: { orgId: string }) {
  const api = useApi();
  const [orders, setOrders] = useState<OrderRow[] | null>(null);
  const [events, setEvents] = useState<OrganizerEvent[]>([]);
  const [eventId, setEventId] = useState('');
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [openOrder, setOpenOrder] = useState<string | null>(null);

  const load = useCallback(() => {
    const qs = eventId ? `?eventId=${eventId}` : '';
    api<OrderRow[]>('GET', `/orgs/${orgId}/orders${qs}`)
      .then(setOrders)
      .catch((e) => setError((e as Error).message));
  }, [api, orgId, eventId]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    api<OrganizerEvent[]>('GET', `/orgs/${orgId}/events`).then(setEvents).catch(() => {});
  }, [api, orgId]);

  const titleById = useMemo(
    () => Object.fromEntries(events.map((e) => [e.id, e.title])),
    [events],
  );

  const rows = useMemo(() => {
    const term = q.trim().toLowerCase();
    return (orders ?? [])
      .filter((o) => !status || o.status === status)
      .filter((o) => !term || (o.buyerEmail ?? '').toLowerCase().includes(term));
  }, [orders, status, q]);

  return (
    <Panel className="p-0">
      <div className="flex flex-wrap items-center gap-2.5 border-b border-border p-4">
        <div className="flex items-center gap-2 rounded-[10px] border border-border bg-background px-3 py-2.5 sm:w-[260px]">
          <Search className="h-4 w-4 text-text-dim" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search by buyer email"
            className="w-full bg-transparent text-[13px] outline-none placeholder:text-text-dim"
          />
        </div>
        <Select value={eventId} onChange={(e) => setEventId(e.target.value)} className="w-auto">
          <option value="">All events</option>
          {events.map((e) => (
            <option key={e.id} value={e.id}>
              {e.title}
            </option>
          ))}
        </Select>
        <Select value={status} onChange={(e) => setStatus(e.target.value)} className="w-auto">
          <option value="">Any status</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {s.toLowerCase().replace('_', ' ')}
            </option>
          ))}
        </Select>
        <span className="ml-auto text-[12px] text-text-dim">
          {rows.length} order{rows.length === 1 ? '' : 's'}
        </span>
      </div>

      <div className="p-4">
        <PageError>{error}</PageError>
        {!orders ? (
          <Loading />
        ) : rows.length === 0 ? (
          <Empty>No orders match.</Empty>
        ) : (
          <table className="w-full border-collapse">
            <thead>
              <tr className="text-left">
                {['Buyer', 'Event', 'Status', 'Amount', 'Date'].map((h, i) => (
                  <th
                    key={h}
                    className={`px-2 pb-3 font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-text-dim ${
                      i >= 3 ? 'text-right' : ''
                    }`}
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((o) => (
                <tr
                  key={o.id}
                  onClick={() => setOpenOrder(o.id)}
                  className="cursor-pointer border-t border-border hover:bg-secondary/40"
                >
                  <td className="px-2 py-3 text-sm">{o.buyerEmail ?? 'guest'}</td>
                  <td className="px-2 py-3 text-sm text-muted-foreground">
                    {titleById[o.eventId] ?? '—'}
                  </td>
                  <td className="px-2 py-3">
                    <Pill tone={o.status === 'PAID' ? 'live' : o.status.includes('REFUND') ? 'past' : 'neutral'}>
                      {o.status.toLowerCase().replace('_', ' ')}
                    </Pill>
                  </td>
                  <td className="px-2 py-3 text-right font-mono text-[13px]">
                    {formatCents(o.amountCents)}
                    {o.refundedCents > 0 && (
                      <span className="text-text-dim"> (−{formatCents(o.refundedCents)})</span>
                    )}
                  </td>
                  <td className="px-2 py-3 text-right font-mono text-[12px] text-text-dim">
                    {o.createdAt ? new Date(o.createdAt).toLocaleDateString() : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {openOrder && (
        <OrderDrawer
          orgId={orgId}
          orderId={openOrder}
          onClose={() => setOpenOrder(null)}
          onRefunded={load}
        />
      )}
    </Panel>
  );
}
