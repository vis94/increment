'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { BarChart3, Pencil, Plus, Search } from 'lucide-react';
import { useApi } from '@/lib/useApi';
import { formatCents } from '@/lib/money';
import type { OrganizerEvent } from '@/lib/types';
import { PageBody, Topbar } from './StudioShell';
import type { EventSummary, SalesReport } from './api-types';
import {
  CapacityBar,
  Empty,
  IconButton,
  Loading,
  PageError,
  Pill,
  StudioButton,
} from './studio-ui';

type Tab = 'live' | 'draft' | 'past';

// Tab derivation (no schema change): Live = published & not ended · Draft = unpublished · Past =
// ended / completed / cancelled.
function tabOf(e: OrganizerEvent): Tab {
  if (e.status === 'DRAFT') return 'draft';
  if (e.status === 'CANCELLED' || e.status === 'COMPLETED') return 'past';
  const ended = e.endsAt ? new Date(e.endsAt).getTime() < Date.now() : false;
  return ended ? 'past' : 'live';
}

function shortDate(iso: string | null, tz: string | null): string {
  if (!iso) return 'Date TBA';
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: tz ?? 'UTC',
  }).format(new Date(iso));
}

export function EventsClient({ orgId }: { orgId: string }) {
  const api = useApi();
  const router = useRouter();
  const [events, setEvents] = useState<OrganizerEvent[] | null>(null);
  const [summaries, setSummaries] = useState<Record<string, EventSummary>>({});
  const [grossByEvent, setGrossByEvent] = useState<Record<string, number>>({});
  const [tab, setTab] = useState<Tab>('live');
  const [q, setQ] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const load = useCallback(() => {
    api<OrganizerEvent[]>('GET', `/orgs/${orgId}/events`)
      .then(async (evs) => {
        setEvents(evs);
        // Gross per event is best-effort — one report call each (small org-scale, v1).
        const entries = await Promise.all(
          evs
            .filter((e) => e.status !== 'DRAFT')
            .map((e) =>
              api<SalesReport>('GET', `/orgs/${orgId}/reports/sales?eventId=${e.id}`)
                .then((r) => [e.id, r.grossSalesCents] as const)
                .catch(() => [e.id, 0] as const),
            ),
        );
        setGrossByEvent(Object.fromEntries(entries));
      })
      .catch((e) => setError((e as Error).message));
    api<EventSummary[]>('GET', `/orgs/${orgId}/events/summary`)
      .then((s) => setSummaries(Object.fromEntries(s.map((x) => [x.eventId, x]))))
      .catch(() => {});
  }, [api, orgId]);

  useEffect(() => {
    load();
  }, [load]);

  const counts = useMemo(() => {
    const c = { live: 0, draft: 0, past: 0 };
    (events ?? []).forEach((e) => (c[tabOf(e)] += 1));
    return c;
  }, [events]);

  const rows = useMemo(() => {
    const term = q.trim().toLowerCase();
    return (events ?? [])
      .filter((e) => tabOf(e) === tab)
      .filter((e) => !term || e.title.toLowerCase().includes(term))
      .sort((a, b) => (b.startsAt ?? '').localeCompare(a.startsAt ?? ''));
  }, [events, tab, q]);

  const TABS: { key: Tab; label: string }[] = [
    { key: 'live', label: 'Live' },
    { key: 'draft', label: 'Draft' },
    { key: 'past', label: 'Past' },
  ];

  return (
    <>
      <Topbar
        title="Events"
        action={
          <StudioButton onClick={() => setCreating(true)}>
            <Plus className="h-4 w-4" /> Create event
          </StudioButton>
        }
      />
      <PageBody>
        <PageError>{error}</PageError>

        <div className="mb-[22px] flex w-fit gap-1 rounded-full border border-border bg-card p-1">
          {TABS.map((t) => (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              className={`flex items-center gap-2 rounded-full px-4 py-2 text-[13px] font-semibold transition-colors ${
                tab === t.key
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {t.label}
              <span className="font-mono text-[11px] opacity-80">{counts[t.key]}</span>
            </button>
          ))}
        </div>

        <div className="mb-3.5 flex items-center gap-2 rounded-[10px] border border-border bg-card px-3 py-2.5 sm:w-[280px]">
          <Search className="h-4 w-4 text-text-dim" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search events"
            className="w-full bg-transparent text-[13px] outline-none placeholder:text-text-dim"
          />
        </div>

        {!events ? (
          <Loading />
        ) : rows.length === 0 ? (
          <Empty>
            {tab === 'live'
              ? 'No live events. Publish a draft to start selling.'
              : tab === 'draft'
                ? 'No drafts. Create an event to get started.'
                : 'No past events yet.'}
          </Empty>
        ) : (
          <table className="w-full border-collapse">
            <thead>
              <tr className="text-left">
                {['Event', 'Status', 'Sold', 'Gross', ''].map((h, i) => (
                  <th
                    key={i}
                    className={`px-3.5 pb-3 font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-text-dim ${
                      i === 4 ? 'text-right' : ''
                    } ${i === 0 ? 'w-[42%]' : ''}`}
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => {
                const sum = summaries[e.id];
                const sold = sum?.sold ?? 0;
                const cap = sum?.capacity ?? 0;
                const pct = cap > 0 ? (sold / cap) * 100 : 0;
                const t = tabOf(e);
                return (
                  <tr
                    key={e.id}
                    className="cursor-pointer border-t border-border align-middle hover:bg-card"
                    onClick={() => router.push(`/dashboard/${orgId}/events/${e.id}`)}
                  >
                    <td className="p-3.5">
                      <div className="flex items-center gap-3.5">
                        {e.imageUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={e.imageUrl}
                            alt=""
                            className="h-[46px] w-[46px] flex-none rounded-[9px] object-cover"
                          />
                        ) : (
                          <span className="h-[46px] w-[46px] flex-none rounded-[9px] bg-secondary" />
                        )}
                        <div className="min-w-0">
                          <div className="truncate text-sm font-semibold">{e.title}</div>
                          <div className="mt-0.5 truncate font-mono text-[12px] text-muted-foreground">
                            {shortDate(e.startsAt, e.timezone)}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="p-3.5">
                      {t === 'live' ? (
                        <Pill tone="live" dot>
                          On sale
                        </Pill>
                      ) : t === 'draft' ? (
                        <Pill tone="draft">Draft</Pill>
                      ) : e.status === 'CANCELLED' ? (
                        <Pill tone="cancel">Cancelled</Pill>
                      ) : (
                        <Pill tone="past">Ended</Pill>
                      )}
                    </td>
                    <td className="p-3.5">
                      {cap > 0 ? (
                        <>
                          <div className="font-mono text-[13px]">
                            {sold.toLocaleString()}{' '}
                            <span className="text-text-dim">/ {cap.toLocaleString()}</span>
                          </div>
                          <CapacityBar pct={pct} />
                        </>
                      ) : (
                        <span className="text-text-dim">—</span>
                      )}
                    </td>
                    <td className="p-3.5">
                      <span className="font-mono text-[14px] font-semibold">
                        {e.status === 'DRAFT' ? '—' : formatCents(grossByEvent[e.id] ?? 0)}
                      </span>
                    </td>
                    <td className="p-3.5">
                      <div
                        className="flex justify-end gap-2"
                        onClick={(ev) => ev.stopPropagation()}
                      >
                        <IconButton
                          title="View sales"
                          onClick={() => router.push(`/dashboard/${orgId}/events/${e.id}?tab=sales`)}
                        >
                          <BarChart3 className="h-[15px] w-[15px]" />
                        </IconButton>
                        <IconButton
                          title="Edit"
                          onClick={() => router.push(`/dashboard/${orgId}/events/${e.id}`)}
                        >
                          <Pencil className="h-[15px] w-[15px]" />
                        </IconButton>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}

        <p className="mt-[22px] font-mono text-[12px] text-text-dim">
          Tabs derive from event status + dates — Live = published &amp; not ended · Draft =
          unpublished · Past = ended / completed / cancelled.
        </p>
      </PageBody>

      {creating && (
        <CreateEventModal
          orgId={orgId}
          onClose={() => setCreating(false)}
          onCreated={(id) => router.push(`/dashboard/${orgId}/events/${id}`)}
        />
      )}
    </>
  );
}

function CreateEventModal({
  orgId,
  onClose,
  onCreated,
}: {
  orgId: string;
  onClose: () => void;
  onCreated: (eventId: string) => void;
}) {
  const api = useApi();
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Keep the slug in lockstep with the title until the user edits it directly.
  const [slugEdited, setSlugEdited] = useState(false);
  function onTitle(v: string) {
    setTitle(v);
    if (!slugEdited)
      setSlug(
        v
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/(^-|-$)/g, ''),
      );
  }

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const e = await api<OrganizerEvent>('POST', `/orgs/${orgId}/events`, { title, slug });
      onCreated(e.id);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[440px] rounded-2xl border border-border bg-card p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="mb-1 text-lg font-bold">Create event</h3>
        <p className="mb-4 text-sm text-muted-foreground">
          Start a draft — you’ll add tickets, timing, and a cover next.
        </p>
        <PageError>{error}</PageError>
        <label className="mb-1 block text-[13px] font-medium" htmlFor="ce-title">
          Title
        </label>
        <input
          id="ce-title"
          value={title}
          onChange={(e) => onTitle(e.target.value)}
          placeholder="Midnight Bass: Warehouse Sessions"
          className="mb-3 w-full rounded-[10px] border border-input bg-background px-3.5 py-2.5 text-sm outline-none focus:border-primary"
        />
        <label className="mb-1 block text-[13px] font-medium" htmlFor="ce-slug">
          Slug
        </label>
        <input
          id="ce-slug"
          value={slug}
          onChange={(e) => {
            setSlugEdited(true);
            setSlug(e.target.value.toLowerCase());
          }}
          placeholder="midnight-bass"
          className="mb-5 w-full rounded-[10px] border border-input bg-background px-3.5 py-2.5 font-mono text-sm outline-none focus:border-primary"
        />
        <div className="flex justify-end gap-2.5">
          <StudioButton variant="ghost" onClick={onClose}>
            Cancel
          </StudioButton>
          <StudioButton disabled={busy || !title || !slug} onClick={create}>
            {busy ? 'Creating…' : 'Create draft'}
          </StudioButton>
        </div>
      </div>
    </div>
  );
}
