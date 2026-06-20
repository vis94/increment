'use client';

import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { useApi } from '@/lib/useApi';
import { formatCents } from '@/lib/money';
import { Loading, Pill, StudioButton } from './studio-ui';
import type { OrderDetail } from './api-types';

// Slide-over with one order's full money breakdown + line items, plus refund (full or partial).
// Refund hits POST /orders/:id/refund (refund:issue) which reverses fee+transfer and revokes
// tickets server-side; money is server-computed (INV-5).
export function OrderDrawer({
  orgId,
  orderId,
  onClose,
  onRefunded,
}: {
  orgId: string;
  orderId: string;
  onClose: () => void;
  onRefunded: () => void;
}) {
  const api = useApi();
  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [partial, setPartial] = useState('');

  function load() {
    api<OrderDetail>('GET', `/orgs/${orgId}/orders/${orderId}`)
      .then(setOrder)
      .catch((e) => setError((e as Error).message));
  }
  useEffect(load, [api, orgId, orderId]);

  async function refund(full: boolean) {
    const amountCents = full ? undefined : Math.round(parseFloat(partial || '0') * 100);
    if (!full && (!amountCents || amountCents <= 0)) {
      setError('Enter a refund amount.');
      return;
    }
    if (
      !window.confirm(
        full
          ? "Refund the full remaining balance? This returns the buyer's money and revokes their tickets."
          : `Refund ${formatCents(amountCents!)} to the buyer?`,
      )
    )
      return;
    setBusy(true);
    setError(null);
    try {
      await api('POST', `/orgs/${orgId}/orders/${orderId}/refund`, {
        amountCents,
        reason: 'organizer refund',
      });
      load();
      onRefunded();
      setPartial('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const Row = ({ label, value, strong }: { label: string; value: string; strong?: boolean }) => (
    <div className={`flex items-center justify-between py-1.5 text-sm ${strong ? 'font-semibold' : ''}`}>
      <span className={strong ? '' : 'text-muted-foreground'}>{label}</span>
      <span className="font-mono">{value}</span>
    </div>
  );

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/60" onClick={onClose}>
      <div
        className="h-full w-full max-w-[440px] overflow-y-auto border-l border-border bg-card p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-5 flex items-start justify-between">
          <div>
            <h3 className="text-lg font-bold">Order</h3>
            <p className="font-mono text-[12px] text-text-dim">{orderId.slice(0, 8)}…</p>
          </div>
          <button onClick={onClose} className="text-text-dim hover:text-foreground">
            <X className="h-5 w-5" />
          </button>
        </div>

        {error && (
          <div className="mb-4 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            {error}
          </div>
        )}

        {!order ? (
          <Loading />
        ) : (
          <>
            <div className="mb-4 flex items-center justify-between">
              <span className="text-sm text-muted-foreground">{order.buyerEmail ?? 'guest'}</span>
              <Pill tone={order.status === 'PAID' ? 'live' : order.status.includes('REFUND') ? 'past' : 'neutral'}>
                {order.status.toLowerCase().replace('_', ' ')}
              </Pill>
            </div>

            <div className="mb-4 rounded-xl border border-border p-3">
              {order.items.map((it, i) => (
                <Row
                  key={it.id}
                  label={`${it.qty} × ticket${it.qty > 1 ? 's' : ''} (line ${i + 1})`}
                  value={formatCents(it.qty * it.unitPriceCents)}
                />
              ))}
            </div>

            <div className="mb-5">
              <Row label="Subtotal" value={formatCents(order.subtotalCents)} />
              {order.discountCents > 0 && (
                <Row label="Discount" value={`−${formatCents(order.discountCents)}`} />
              )}
              <Row label="Tax" value={formatCents(order.taxCents)} />
              <Row label="Fees" value={formatCents(order.feeCents)} />
              <div className="my-1 border-t border-border" />
              <Row label="Total charged" value={formatCents(order.amountCents)} strong />
              {order.refundedCents > 0 && (
                <Row label="Refunded" value={`−${formatCents(order.refundedCents)}`} />
              )}
            </div>

            {order.refundable ? (
              <div className="rounded-xl border border-border p-4">
                <h4 className="mb-2 text-sm font-semibold">Refund</h4>
                <div className="mb-2.5 flex gap-2">
                  <input
                    inputMode="decimal"
                    value={partial}
                    onChange={(e) => setPartial(e.target.value)}
                    placeholder="Partial amount (USD)"
                    className="flex-1 rounded-[10px] border border-input bg-background px-3 py-2 text-sm outline-none focus:border-primary"
                  />
                  <StudioButton variant="ghost" disabled={busy || !partial} onClick={() => refund(false)}>
                    Refund part
                  </StudioButton>
                </div>
                <StudioButton variant="danger" className="w-full" disabled={busy} onClick={() => refund(true)}>
                  {busy ? 'Refunding…' : 'Refund full remaining balance'}
                </StudioButton>
              </div>
            ) : (
              <p className="text-sm text-text-dim">This order can’t be refunded.</p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
