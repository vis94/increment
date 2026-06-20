'use client';

import { Component, type ReactNode } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatCents } from '@/lib/money';
import type { SalesTimePoint } from './api-types';

// Themed Recharts wrappers for the Studio (dark). Colors come from the theme tokens (lime accent)
// so they track the surface. Kept dependency-light: two chart shapes cover Tier-1 "Pulse".
//
// Hardening: charts disable animation (`isAnimationActive={false}`) — Recharts' animation timer can
// fire on an unmounted node when you navigate away mid-animation, which white-screens the app; and
// every chart renders inside <ChartBoundary> so a render throw degrades to a small notice instead of
// crashing the whole dashboard.

const LIME = 'oklch(0.84 0.19 130)';
const GRID = 'oklch(0.26 0.01 260)';
const DIM = 'oklch(0.5 0.01 260)';

// Never throw on a tick value: Recharts may call a tickFormatter with an unexpected value during
// transitions, and Intl.DateTimeFormat.format(InvalidDate) raises a RangeError.
function shortDay(date: unknown) {
  if (typeof date !== 'string') return '';
  const d = new Date(date + 'T00:00:00Z');
  if (Number.isNaN(d.getTime())) return date;
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(d);
}

// Isolates a chart's render so a Recharts/layout exception can't take down the whole page.
class ChartBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (this.state.failed) {
      return (
        <div className="flex h-[180px] items-center justify-center text-sm text-text-dim">
          Chart unavailable.
        </div>
      );
    }
    return this.props.children;
  }
}

function ChartTooltip({
  active,
  payload,
  label,
  kind,
}: {
  active?: boolean;
  payload?: { value: number }[];
  label?: string;
  kind: 'money' | 'count';
}) {
  if (!active || !payload?.length) return null;
  const v = payload[0].value;
  return (
    <div className="rounded-lg border border-border bg-popover px-3 py-2 text-xs shadow-xl">
      <div className="mb-0.5 font-mono text-text-dim">{label ? shortDay(label) : ''}</div>
      <div className="font-mono font-semibold">
        {kind === 'money' ? formatCents(v) : v.toLocaleString()}
      </div>
    </div>
  );
}

// Daily gross revenue area chart.
export function RevenueChart({ data }: { data: SalesTimePoint[] }) {
  const dollars = data.map((p) => ({ ...p, gross: p.grossCents / 100 }));
  return (
    <ChartBoundary>
      <ResponsiveContainer width="100%" height={220}>
        <AreaChart data={dollars} margin={{ top: 8, right: 8, left: 4, bottom: 0 }}>
          <defs>
            <linearGradient id="revFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={LIME} stopOpacity={0.35} />
              <stop offset="100%" stopColor={LIME} stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke={GRID} vertical={false} />
          <XAxis
            dataKey="date"
            tickFormatter={shortDay}
            tick={{ fill: DIM, fontSize: 11 }}
            tickLine={false}
            axisLine={{ stroke: GRID }}
            minTickGap={28}
          />
          <YAxis
            tickFormatter={(v) => `$${v >= 1000 ? `${Math.round(v / 1000)}k` : v}`}
            tick={{ fill: DIM, fontSize: 11 }}
            tickLine={false}
            axisLine={false}
            width={44}
          />
          <Tooltip content={<ChartTooltip kind="money" />} cursor={{ stroke: GRID }} />
          <Area
            type="monotone"
            dataKey="grossCents"
            stroke={LIME}
            strokeWidth={2}
            fill="url(#revFill)"
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </ChartBoundary>
  );
}

// Cumulative tickets sold vs total capacity (sell-through pace) — answers "will I sell out?".
export function SellThroughChart({ data, capacity }: { data: SalesTimePoint[]; capacity: number }) {
  let running = 0;
  const cumulative = data.map((p) => {
    running += p.tickets;
    return { date: p.date, sold: running };
  });
  return (
    <ChartBoundary>
      <ResponsiveContainer width="100%" height={220}>
        <AreaChart data={cumulative} margin={{ top: 8, right: 8, left: 4, bottom: 0 }}>
          <CartesianGrid stroke={GRID} vertical={false} />
          <XAxis
            dataKey="date"
            tickFormatter={shortDay}
            tick={{ fill: DIM, fontSize: 11 }}
            tickLine={false}
            axisLine={{ stroke: GRID }}
            minTickGap={28}
          />
          <YAxis
            domain={[0, capacity > 0 ? capacity : 'auto']}
            tick={{ fill: DIM, fontSize: 11 }}
            tickLine={false}
            axisLine={false}
            width={44}
          />
          <Tooltip content={<ChartTooltip kind="count" />} cursor={{ stroke: GRID }} />
          <Area
            type="monotone"
            dataKey="sold"
            stroke={LIME}
            strokeWidth={2}
            fill="transparent"
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </ChartBoundary>
  );
}

// Horizontal-ish bar of gross by ticket type.
export function TicketTypeBars({
  data,
}: {
  data: { name: string; grossCents: number }[];
}) {
  const dollars = data.map((d) => ({ ...d, gross: d.grossCents / 100 }));
  return (
    <ChartBoundary>
      <ResponsiveContainer width="100%" height={Math.max(140, data.length * 46)}>
        <BarChart data={dollars} layout="vertical" margin={{ top: 4, right: 12, left: 4, bottom: 0 }}>
          <CartesianGrid stroke={GRID} horizontal={false} />
          <XAxis
            type="number"
            tickFormatter={(v) => `$${v >= 1000 ? `${Math.round(v / 1000)}k` : v}`}
            tick={{ fill: DIM, fontSize: 11 }}
            tickLine={false}
            axisLine={false}
          />
          <YAxis
            type="category"
            dataKey="name"
            tick={{ fill: DIM, fontSize: 12 }}
            tickLine={false}
            axisLine={false}
            width={110}
          />
          <Tooltip content={<ChartTooltip kind="money" />} cursor={{ fill: 'oklch(0.2 0.012 260 / 0.4)' }} />
          <Bar dataKey="grossCents" radius={[0, 5, 5, 0]} maxBarSize={26} isAnimationActive={false}>
            {dollars.map((_, i) => (
              <Cell key={i} fill={LIME} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </ChartBoundary>
  );
}
