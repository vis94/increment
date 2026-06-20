'use client';

import { useCallback, useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { useApi } from '@/lib/useApi';
import { formatCents } from '@/lib/money';
import type { OrganizerEvent } from '@/lib/types';
import type { SalesReport } from './api-types';
import { Loading, Panel, PanelHeader, Select, StatCard, StudioButton } from './studio-ui';

export function ReportingClient({ orgId }: { orgId: string }) {
  const api = useApi();
  const [events, setEvents] = useState<OrganizerEvent[]>([]);
  const [eventId, setEventId] = useState('');
  const [report, setReport] = useState<SalesReport | null>(null);

  useEffect(() => {
    api<OrganizerEvent[]>('GET', `/orgs/${orgId}/events`).then(setEvents).catch(() => {});
  }, [api, orgId]);

  const load = useCallback(() => {
    setReport(null);
    const qs = eventId ? `?eventId=${eventId}` : '';
    api<SalesReport>('GET', `/orgs/${orgId}/reports/sales${qs}`).then(setReport).catch(() => {});
  }, [api, orgId, eventId]);
  useEffect(() => {
    load();
  }, [load]);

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
            Time-series, by-source, and demographic reports arrive in v2 — the underlying data is
            already being captured.
          </p>
        </>
      )}
    </div>
  );
}
