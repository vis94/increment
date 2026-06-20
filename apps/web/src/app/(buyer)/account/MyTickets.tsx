'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Receipt } from 'lucide-react';
import { useApi } from '@/lib/useApi';
import { formatCents } from '@/lib/money';
import { formatEventTime, type MyOrder } from '@/lib/types';
import { Badge } from '@/components/ui/badge';
import { AccountHeader } from './AccountTabs';

function orderBadge(status: string): { label: string; variant: 'success' | 'warning' | 'danger' | 'default' } {
  const s = status.toUpperCase();
  if (s === 'PAID') return { label: 'Paid', variant: 'success' };
  if (s === 'PARTIALLY_REFUNDED') return { label: 'Partially refunded', variant: 'warning' };
  if (s === 'REFUNDED') return { label: 'Refunded', variant: 'warning' };
  if (s === 'CANCELLED') return { label: 'Cancelled', variant: 'danger' };
  if (s === 'PAYMENT_FAILED') return { label: 'Payment failed', variant: 'danger' };
  return { label: status.replace(/_/g, ' ').toLowerCase(), variant: 'default' };
}

// The attendee's purchase history (GET /me/orders — scoped to the logged-in buyer).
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
      <AccountHeader />

      {error && (
        <p className="rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {error}
        </p>
      )}

      {!orders ? (
        <p className="py-10 text-center text-sm text-muted-foreground">Loading your orders…</p>
      ) : orders.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-border py-16 text-center">
          <span className="flex size-12 items-center justify-center rounded-full bg-secondary">
            <Receipt className="size-6 text-muted-foreground" />
          </span>
          <p className="mt-4 font-semibold">No orders yet</p>
          <Link
            href="/"
            className="mt-5 inline-flex items-center gap-1.5 rounded-full bg-foreground px-5 py-2.5 text-sm font-semibold text-background transition-opacity hover:opacity-90"
          >
            Browse events <ArrowRight className="size-4" />
          </Link>
        </div>
      ) : (
        <div className="space-y-3">
          {orders.map((o) => {
            const b = orderBadge(o.status);
            return (
              <div
                key={o.id}
                className="rounded-2xl border border-border bg-card p-5 shadow-sm"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="truncate text-base font-bold tracking-[-0.01em]">
                      {o.eventTitle ?? 'Event'}
                    </h3>
                    <p className="mt-0.5 font-mono text-[12px] uppercase tracking-[0.08em] text-muted-foreground">
                      {formatEventTime(o.eventStartsAt, null)}
                    </p>
                  </div>
                  <Badge variant={b.variant}>{b.label}</Badge>
                </div>

                <div className="mt-4 flex items-end justify-between border-t border-border pt-3">
                  <div className="text-[13px] text-muted-foreground">
                    Order {o.id.slice(0, 8)} · tickets emailed with QR codes
                  </div>
                  <div className="text-right">
                    <div className="text-lg font-bold">{formatCents(o.amountCents, o.currency)}</div>
                    {o.refundedCents > 0 && (
                      <div className="text-[13px] text-muted-foreground">
                        −{formatCents(o.refundedCents, o.currency)} refunded
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
