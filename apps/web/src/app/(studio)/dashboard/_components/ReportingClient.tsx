'use client';

import { useCallback, useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { useApi } from '@/lib/useApi';
import { formatCents } from '@/lib/money';
import type { OrganizerEvent } from '@/lib/types';
import type { SalesReport, SalesTimePoint, TicketTypeSales } from './api-types';
import { Empty, Loading, Panel, PanelHeader, Select, StatCard, StudioButton } from './studio-ui';
import { RevenueChart, TicketTypeBars } from './charts';

const RANGES = [
  { days: 7, label: '7d' },
  { days: 30, label: '30d' },
  { days: 90, label: '90d' },
];

// One ticket type as seen on the event detail (name + inventory) — used to label by-type sales.
interface DetailTT {
  id: string;
  name: string;
  inventory: { total: number; sold: number };
}

export function ReportingClient({ orgId }: { orgId: string }) {
  const api = useApi();
  const [events, setEvents] = useState<OrganizerEvent[]>([]);
  const [eventId, setEventId] = useState('');
  const [report, setReport] = useState<SalesReport | null>(null);
  const [series, setSeries] = useState<SalesTimePoint[] | null>(null);
  const [days, setDays] = useState(30);
  const [byType, setByType] = useState<TicketTypeSales[]>([]);
  const [ticketTypes, setTicketTypes] = useState<DetailTT[]>([]);

  useEffect(() => {
    api<OrganizerEvent[]>('GET', `/orgs/${orgId}/events`).then(setEvents).catch(() => {});
  }, [api, orgId]);

  const load = useCallback(() => {
    setReport(null);
    setSeries(null);
    const qs = eventId ? `?eventId=${eventId}` : '';
    api<SalesReport>('GET', `/orgs/${orgId}/reports/sales${qs}`).then(setReport).catch(() => {});
    api<SalesTimePoint[]>('GET', `/orgs/${orgId}/reports/timeseries?days=${days}${eventId ? `&eventId=${eventId}` : ''}`)
      .then(setSeries)
      .catch(() => {});
    // Sales-by-ticket-type only makes sense scoped to one event (names span events otherwise).
    if (eventId) {
      api<TicketTypeSales[]>('GET', `/orgs/${orgId}/reports/ticket-type-sales?eventId=${eventId}`)
        .then(setByType)
        .catch(() => setByType([]));
      api<{ ticketTypes: DetailTT[] }>('GET', `/orgs/${orgId}/events/${eventId}`)
        .then((d) => setTicketTypes(d.ticketTypes))
        .catch(() => setTicketTypes([]));
    } else {
      setByType([]);
      setTicketTypes([]);
    }
  }, [api, orgId, eventId, days]);
  useEffect(() => {
    load();
  }, [load]);

  // Merge per-type gross/sold (ordering) with names + capacity (catalog) by ticketTypeId.
  const typeBars = ticketTypes
    .map((tt) => {
      const sales = byType.find((b) => b.ticketTypeId === tt.id);
      return {
        name: tt.name,
        grossCents: sales?.grossCents ?? 0,
        sold: tt.inventory.sold,
        capacity: tt.inventory.total,
      };
    })
    .sort((a, b) => b.grossCents - a.grossCents);

  function downloadCsv() {
    if (!report) return;
    const scope = eventId ? events.find((e) => e.id === eventId)?.title ?? eventId : 'All events';
    const rows: [string, string][] = [
      ['Scope', scope],
      ['Orders', String(report.ordersCount)],
      ['Gross sales', (report.grossSalesCents / 100).toFixed(2)],
      ['Discounts', (report.discountsCents / 100).toFixed(2)],
      ['Tax collected', (report.taxCollectedCents / 100).toFixed(2)],
      ['Platform fees', (report.platformFeesCents / 100).toFixed(2)],
      ['Total charged', (report.totalChargedCents / 100).toFixed(2)],
      ['Refunded', (report.refundedCents / 100).toFixed(2)],
      ['Net collected', (report.netCollectedCents / 100).toFixed(2)],
    ];
    const csv = ['Metric,Value', ...rows.map(([k, v]) => `"${k}","${v}"`)].join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sales-report-${eventId || 'all'}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const Line = ({ label, value, tone }: { label: string; value: string; tone?: 'accent' }) => (
    <div className="flex items-center justify-between border-t border-border py-2.5 text-sm first:border-t-0">
      <span className={tone === 'accent' ? 'font-medium text-primary' : 'text-muted-foreground'}>
        {label}
      </span>
      <span className="font-mono">{value}</span>
    </div>
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2.5">
        <Select value={eventId} onChange={(e) => setEventId(e.target.value)} className="w-auto">
          <option value="">All events</option>
          {events.map((e) => (
            <option key={e.id} value={e.id}>
              {e.title}
            </option>
          ))}
        </Select>
        <StudioButton variant="ghost" disabled={!report} onClick={downloadCsv} className="ml-auto">
          <Download className="h-4 w-4" /> Export CSV
        </StudioButton>
      </div>

      {!report ? (
        <Loading />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
            <StatCard label="Gross sales" value={formatCents(report.grossSalesCents)} />
            <StatCard
              label="Tax collected"
              value={formatCents(report.taxCollectedCents)}
              hint="sales tax (ADR-011)"
              hintTone="accent"
            />
            <StatCard label="Platform fees" value={formatCents(report.platformFeesCents)} />
            <StatCard label="Net collected" value={formatCents(report.netCollectedCents)} />
          </div>

          <Panel>
            <PanelHeader
              title="Revenue over time"
              action={
                <div className="flex gap-1 rounded-full border border-border bg-background p-0.5">
                  {RANGES.map((r) => (
                    <button
                      key={r.days}
                      onClick={() => setDays(r.days)}
                      className={`rounded-full px-2.5 py-1 font-mono text-[11px] font-semibold transition-colors ${
                        days === r.days
                          ? 'bg-primary text-primary-foreground'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      {r.label}
                    </button>
                  ))}
                </div>
              }
            />
            {!series ? (
              <Loading />
            ) : series.some((p) => p.grossCents > 0) ? (
              <RevenueChart data={series} />
            ) : (
              <Empty>No sales in this window.</Empty>
            )}
          </Panel>

          {eventId && (
            <Panel>
              <PanelHeader title="Sales by ticket type" />
              {typeBars.length === 0 ? (
                <Empty>No ticket types.</Empty>
              ) : (
                <>
                  <TicketTypeBars data={typeBars} />
                  <div className="mt-3 border-t border-border pt-3">
                    {typeBars.map((t) => (
                      <div key={t.name} className="flex items-center justify-between py-1.5 text-sm">
                        <span className="text-muted-foreground">{t.name}</span>
                        <span className="font-mono">
                          {formatCents(t.grossCents)}{' '}
                          <span className="text-text-dim">
                            · {t.sold}/{t.capacity} ({t.capacity > 0 ? Math.round((t.sold / t.capacity) * 100) : 0}%)
                          </span>
                        </span>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </Panel>
          )}

          <Panel>
            <PanelHeader title="Breakdown" />
            <Line label={`Orders`} value={report.ordersCount.toLocaleString()} />
            <Line label="Gross sales (face value)" value={formatCents(report.grossSalesCents)} />
            <Line label="Discounts" value={`−${formatCents(report.discountsCents)}`} />
            <Line label="Tax collected" value={formatCents(report.taxCollectedCents)} tone="accent" />
            <Line label="Platform fees" value={formatCents(report.platformFeesCents)} />
            <Line label="Total charged to buyers" value={formatCents(report.totalChargedCents)} />
            <Line label="Refunded" value={`−${formatCents(report.refundedCents)}`} />
            <div className="mt-2 flex items-center justify-between border-t-2 border-border pt-3 text-base font-bold">
              <span>Net collected</span>
              <span className="font-mono">{formatCents(report.netCollectedCents)}</span>
            </div>
          </Panel>

          <p className="font-mono text-[12px] text-text-dim">
            Conversion-funnel, by-source, and demographic reports arrive next — that data is already
            being captured.
          </p>
        </>
      )}
    </div>
  );
}
