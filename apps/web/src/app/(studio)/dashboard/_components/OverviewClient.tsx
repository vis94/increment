'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, TrendingUp } from 'lucide-react';
import { useApi } from '@/lib/useApi';
import { formatCents } from '@/lib/money';
import {
  Banner,
  Empty,
  Eyebrow,
  Loading,
  Panel,
  PanelHeader,
  StatCard,
  StudioButton,
} from './studio-ui';
import type { ConnectStatus, OrderRow, SalesReport, EventSummary } from './api-types';

export function OverviewClient({ orgId }: { orgId: string }) {
  const api = useApi();
  const [report, setReport] = useState<SalesReport | null>(null);
  const [orders, setOrders] = useState<OrderRow[] | null>(null);
  const [connect, setConnect] = useState<ConnectStatus | null>(null);
  const [summaries, setSummaries] = useState<EventSummary[]>([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api<SalesReport>('GET', `/orgs/${orgId}/reports/sales`).then(setReport).catch(() => {});
    api<OrderRow[]>('GET', `/orgs/${orgId}/orders`).then(setOrders).catch(() => {});
    api<ConnectStatus>('GET', `/orgs/${orgId}/connect/status`).then(setConnect).catch(() => {});
    api<EventSummary[]>('GET', `/orgs/${orgId}/events/summary`).then(setSummaries).catch(() => {});
  }, [api, orgId]);

  useEffect(() => {
    load();
  }, [load]);

  async function setUpPayouts() {
    setBusy(true);
    try {
      const origin = window.location.origin;
      const { url } = await api<{ url: string }>('POST', `/orgs/${orgId}/connect/onboarding-link`, {
        returnUrl: `${origin}/dashboard/${orgId}?connect=return`,
        refreshUrl: `${origin}/dashboard/${orgId}?connect=refresh`,
      });
      window.location.href = url;
    } catch {
      setBusy(false);
    }
  }

  const ticketsSold = summaries.reduce((a, s) => a + s.sold, 0);

  return (
    <>
      {connect && !connect.chargesEnabled && (
        <Banner
          tone="warning"
          title="Finish payout setup to start selling."
          body="Connect your bank with Stripe to publish events and receive payouts."
          action={
            <StudioButton onClick={setUpPayouts} disabled={busy}>
              {busy ? 'Redirecting…' : connect.detailsSubmitted ? 'Continue setup' : 'Set up payouts'}
            </StudioButton>
          }
        />
      )}

      <div className="mb-[22px] grid grid-cols-2 gap-3.5 lg:grid-cols-4">
        <StatCard
          label="Gross sales"
          value={report ? formatCents(report.grossSalesCents) : '—'}
          hint="face value sold"
        />
        <StatCard label="Tickets sold" value={ticketsSold.toLocaleString()} hint="across all events" />
        <StatCard
          label="Net to you"
          value={report ? formatCents(report.netCollectedCents) : '—'}
          hint="after fees + tax + refunds"
        />
        <StatCard
          label="Refunded"
          value={report ? formatCents(report.refundedCents) : '—'}
          hint={report ? `${report.ordersCount} orders total` : undefined}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-[1.5fr_1fr]">
        <Panel>
          <PanelHeader
            title={
              <span className="flex items-center gap-2">
                Revenue
                <span className="rounded-[5px] border border-primary/40 px-1.5 py-0.5 font-mono text-[9px] font-medium uppercase tracking-[0.08em] text-primary">
                  Planned analytics
                </span>
              </span>
            }
          />
          <div className="flex h-[150px] items-end gap-2">
            {[38, 52, 44, 61, 55, 84, 70, 78, 92, 66, 72, 58].map((h, i) => (
              <div
                key={i}
                className="flex-1 rounded-t bg-secondary"
                style={{ height: `${h}%`, opacity: 0.5 }}
              />
            ))}
          </div>
          <p className="mt-3 font-mono text-[11px] text-text-dim">
            Daily gross — the time-series chart lands in v2 (funnel + revenue data is already being
            collected).
          </p>
        </Panel>

        <Panel>
          <PanelHeader
            title="Recent orders"
            action={
              <Link
                href={`/dashboard/${orgId}/orders`}
                className="text-text-dim hover:text-foreground"
              >
                <ArrowRight className="h-[18px] w-[18px]" />
              </Link>
            }
          />
          {!orders ? (
            <Loading />
          ) : orders.length === 0 ? (
            <Empty>No orders yet.</Empty>
          ) : (
            <div>
              {orders.slice(0, 6).map((o) => {
                const refunded = o.refundedCents > 0;
                return (
                  <div
                    key={o.id}
                    className="flex items-center gap-3 border-t border-border py-3 first:border-t-0"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13px] font-semibold">
                        {o.buyerEmail ?? 'guest'}
                      </div>
                      <Eyebrow className="normal-case tracking-normal">
                        {o.status.toLowerCase().replace('_', ' ')}
                      </Eyebrow>
                    </div>
                    <span
                      className={`font-mono text-[13px] font-semibold ${refunded ? 'text-text-dim' : ''}`}
                    >
                      {refunded ? `−${formatCents(o.refundedCents)}` : formatCents(o.amountCents)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </Panel>
      </div>

      {report && report.ordersCount > 0 && (
        <p className="mt-5 flex items-center gap-1.5 font-mono text-[11px] text-text-dim">
          <TrendingUp className="h-3.5 w-3.5" /> {report.ordersCount} orders · {formatCents(report.totalChargedCents)} charged · {formatCents(report.platformFeesCents)} platform fees
        </p>
      )}
    </>
  );
}
