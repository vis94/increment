'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { useApi, useUpload } from '@/lib/useApi';
import { formatCents } from '@/lib/money';
import {
  AGE_RESTRICTION_LABELS,
  EVENT_CATEGORIES,
  type AgeRestriction,
  type ArtistSearchResult,
  type EventInfoSection,
  type OrganizerEvent,
  type OrganizerPerformer,
  type OrganizerTicketType,
  type Venue,
} from '@/lib/types';
import { PageBody, Topbar } from './StudioShell';
import { OrderDrawer } from './OrderDrawer';
import { RevenueChart, SellThroughChart } from './charts';
import { PlaceAutocomplete, placesEnabled, type PlaceResult } from '@/components/PlaceAutocomplete';
import type { OrderRow, SalesReport, SalesTimePoint, TicketTypeInventory } from './api-types';
import {
  CapacityBar,
  Empty,
  Field,
  Input,
  Loading,
  PageError,
  PageNotice,
  Panel,
  PanelHeader,
  Pill,
  Select,
  StatCard,
  StudioButton,
  Textarea,
} from './studio-ui';

type TicketTypeFull = OrganizerTicketType & { inventory: TicketTypeInventory };
interface EventDetailFull {
  event: OrganizerEvent;
  ticketTypes: TicketTypeFull[];
  performers: OrganizerPerformer[];
}

type SubTab = 'sales' | 'details' | 'tickets' | 'lineup' | 'entry';

export function EventDetailClient({ orgId, eventId }: { orgId: string; eventId: string }) {
  const api = useApi();
  const router = useRouter();
  const initialTab = (useSearchParams().get('tab') as SubTab) || 'sales';
  const [detail, setDetail] = useState<EventDetailFull | null>(null);
  const [tab, setTab] = useState<SubTab>(initialTab);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(() => {
    api<EventDetailFull>('GET', `/orgs/${orgId}/events/${eventId}`)
      .then(setDetail)
      .catch((e) => setError((e as Error).message));
  }, [api, orgId, eventId]);

  useEffect(() => {
    load();
  }, [load]);

  if (error && !detail)
    return (
      <>
        <Topbar title="Event" />
        <PageBody>
          <PageError>{error}</PageError>
        </PageBody>
      </>
    );
  if (!detail)
    return (
      <>
        <Topbar title="Event" />
        <PageBody>
          <Loading />
        </PageBody>
      </>
    );

  const { event } = detail;
  const published = event.status === 'PUBLISHED';
  const cancelled = event.status === 'CANCELLED';

  async function publish() {
    setError(null);
    setNotice(null);
    try {
      await api('POST', `/orgs/${orgId}/events/${eventId}/publish`, {});
      setNotice('Event published — it’s now live and on sale.');
      load();
    } catch (e) {
      const msg = (e as Error).message;
      setError(
        msg === 'org.charges_not_enabled'
          ? 'Finish payout setup before publishing — set it up under Payouts.'
          : msg,
      );
    }
  }

  const TABS: { key: SubTab; label: string }[] = [
    { key: 'sales', label: 'Sales' },
    { key: 'details', label: 'Details' },
    { key: 'tickets', label: 'Tickets' },
    { key: 'lineup', label: 'Lineup' },
    { key: 'entry', label: 'Entry' },
  ];

  return (
    <>
      <Topbar
        title={
          <span className="flex items-center gap-3">
            <button
              onClick={() => router.push(`/dashboard/${orgId}/events`)}
              className="text-text-dim hover:text-foreground"
              title="Back to events"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
            <span className="max-w-[36ch] truncate">{event.title}</span>
            {published ? (
              <Pill tone="live" dot>
                On sale
              </Pill>
            ) : cancelled ? (
              <Pill tone="cancel">Cancelled</Pill>
            ) : (
              <Pill tone="draft">Draft</Pill>
            )}
          </span>
        }
        action={
          !cancelled && (
            <StudioButton onClick={publish}>
              {published ? 'Re-publish' : 'Publish event'}
            </StudioButton>
          )
        }
      />
      <PageBody>
        <PageError>{error}</PageError>
        <PageNotice>{notice}</PageNotice>

        <div className="mb-[22px] flex w-fit gap-1 rounded-full border border-border bg-card p-1">
          {TABS.map((t) => (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              className={`rounded-full px-4 py-2 text-[13px] font-semibold transition-colors ${
                tab === t.key
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {tab === 'sales' && <SalesTab orgId={orgId} eventId={eventId} detail={detail} />}
        {tab === 'details' && (
          <DetailsTab orgId={orgId} event={event} onSaved={load} onError={setError} />
        )}
        {tab === 'tickets' && (
          <TicketsTab orgId={orgId} eventId={eventId} detail={detail} onChange={load} onError={setError} />
        )}
        {tab === 'lineup' && (
          <LineupTab orgId={orgId} eventId={eventId} detail={detail} onChange={load} onError={setError} />
        )}
        {tab === 'entry' && <EntryTab orgId={orgId} eventId={eventId} onError={setError} />}

        {!cancelled && (tab === 'details' || tab === 'sales') && (
          <CancelPanel orgId={orgId} eventId={eventId} onCancelled={load} onError={setError} />
        )}
      </PageBody>
    </>
  );
}

// ── Inventory ledger (reflects the ticket_inventory contract: total / sold / held / available) ──
function Ledger({ types }: { types: TicketTypeFull[] }) {
  return (
    <Panel>
      <PanelHeader title="Inventory" />
      {types.length === 0 ? (
        <Empty>No ticket types yet.</Empty>
      ) : (
        <table className="w-full border-collapse">
          <thead>
            <tr className="text-left">
              {['Ticket type', 'Price', 'Sold', 'Held', 'Available', 'Capacity'].map((h, i) => (
                <th
                  key={h}
                  className={`pb-3 font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-text-dim ${
                    i === 0 ? '' : 'text-right'
                  }`}
                >
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {types.map((t) => {
              const inv = t.inventory;
              const pct = inv.total > 0 ? (inv.sold / inv.total) * 100 : 0;
              return (
                <tr key={t.id} className="border-t border-border">
                  <td className="py-3">
                    <div className="text-sm font-semibold">{t.name}</div>
                    <CapacityBar pct={pct} />
                  </td>
                  <td className="py-3 text-right font-mono text-[13px]">
                    {formatCents(t.priceCents, t.currency)}
                  </td>
                  <td className="py-3 text-right font-mono text-[13px] font-semibold">{inv.sold}</td>
                  <td className="py-3 text-right font-mono text-[13px] text-muted-foreground">
                    {inv.held}
                  </td>
                  <td className="py-3 text-right font-mono text-[13px]">{inv.available}</td>
                  <td className="py-3 text-right font-mono text-[13px] text-text-dim">{inv.total}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </Panel>
  );
}

function SalesTab({
  orgId,
  eventId,
  detail,
}: {
  orgId: string;
  eventId: string;
  detail: EventDetailFull;
}) {
  const api = useApi();
  const [report, setReport] = useState<SalesReport | null>(null);
  const [orders, setOrders] = useState<OrderRow[] | null>(null);
  const [series, setSeries] = useState<SalesTimePoint[] | null>(null);
  const [openOrder, setOpenOrder] = useState<string | null>(null);

  const load = useCallback(() => {
    api<SalesReport>('GET', `/orgs/${orgId}/reports/sales?eventId=${eventId}`).then(setReport).catch(() => {});
    api<OrderRow[]>('GET', `/orgs/${orgId}/orders?eventId=${eventId}`).then(setOrders).catch(() => {});
    api<SalesTimePoint[]>('GET', `/orgs/${orgId}/reports/timeseries?eventId=${eventId}&days=30`)
      .then(setSeries)
      .catch(() => {});
  }, [api, orgId, eventId]);
  useEffect(() => {
    load();
  }, [load]);

  const sold = detail.ticketTypes.reduce((a, t) => a + t.inventory.sold, 0);
  const capacity = detail.ticketTypes.reduce((a, t) => a + t.inventory.total, 0);
  const hasSales = !!series?.some((p) => p.grossCents > 0);

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
        <StatCard label="Gross sales" value={report ? formatCents(report.grossSalesCents) : '—'} />
        <StatCard label="Tickets sold" value={sold.toLocaleString()} />
        <StatCard label="Net collected" value={report ? formatCents(report.netCollectedCents) : '—'} />
        <StatCard label="Refunded" value={report ? formatCents(report.refundedCents) : '—'} />
      </div>

      {hasSales && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Panel>
            <PanelHeader title="Revenue" action={<span className="font-mono text-[10px] uppercase tracking-[0.08em] text-text-dim">Last 30 days</span>} />
            <RevenueChart data={series!} />
          </Panel>
          <Panel>
            <PanelHeader
              title="Sell-through pace"
              action={
                <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-text-dim">
                  {sold}/{capacity} sold
                </span>
              }
            />
            <SellThroughChart data={series!} capacity={capacity} />
          </Panel>
        </div>
      )}

      <Ledger types={detail.ticketTypes} />

      <Panel>
        <PanelHeader title="Orders" />
        {!orders ? (
          <Loading />
        ) : orders.length === 0 ? (
          <Empty>No orders yet.</Empty>
        ) : (
          <div>
            {orders.map((o) => (
              <button
                key={o.id}
                onClick={() => setOpenOrder(o.id)}
                className="flex w-full items-center gap-3 border-t border-border py-3 text-left first:border-t-0 hover:bg-secondary/40"
              >
                <span className="min-w-0 flex-[2] truncate text-sm">{o.buyerEmail ?? 'guest'}</span>
                <Pill tone={o.status === 'PAID' ? 'live' : o.status.includes('REFUND') ? 'past' : 'neutral'}>
                  {o.status.toLowerCase().replace('_', ' ')}
                </Pill>
                <span className="flex-1 text-right font-mono text-[13px]">
                  {formatCents(o.amountCents)}
                  {o.refundedCents > 0 && (
                    <span className="text-text-dim"> (−{formatCents(o.refundedCents)})</span>
                  )}
                </span>
              </button>
            ))}
          </div>
        )}
      </Panel>

      {openOrder && (
        <OrderDrawer
          orgId={orgId}
          orderId={openOrder}
          onClose={() => setOpenOrder(null)}
          onRefunded={load}
        />
      )}
    </div>
  );
}

function TicketsTab({
  orgId,
  eventId,
  detail,
  onChange,
  onError,
}: {
  orgId: string;
  eventId: string;
  detail: EventDetailFull;
  onChange: () => void;
  onError: (m: string) => void;
}) {
  const api = useApi();
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [qty, setQty] = useState('');
  const [busy, setBusy] = useState(false);

  async function add() {
    setBusy(true);
    try {
      await api('POST', `/orgs/${orgId}/events/${eventId}/ticket-types`, {
        name,
        priceCents: Math.round(parseFloat(price || '0') * 100), // INV-5: server stores cents
        quantityTotal: parseInt(qty || '0', 10),
      });
      setName('');
      setPrice('');
      setQty('');
      onChange();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <Ledger types={detail.ticketTypes} />
      <Panel>
        <PanelHeader title="Add ticket type" />
        <div className="grid gap-3 sm:grid-cols-[2fr_1fr_1fr]">
          <Field label="Name" htmlFor="tt-name">
            <Input
              id="tt-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="General Admission"
            />
          </Field>
          <Field label="Price (USD)" htmlFor="tt-price">
            <Input
              id="tt-price"
              inputMode="decimal"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
              placeholder="50.00"
            />
          </Field>
          <Field label="Capacity" htmlFor="tt-qty">
            <Input
              id="tt-qty"
              inputMode="numeric"
              value={qty}
              onChange={(e) => setQty(e.target.value)}
              placeholder="200"
            />
          </Field>
        </div>
        <StudioButton variant="ghost" disabled={busy || !name || !price || !qty} onClick={add}>
          {busy ? 'Adding…' : 'Add ticket type'}
        </StudioButton>
        <p className="mt-2 text-[12px] text-text-dim">
          Capacity seeds inventory at publish. You can raise it later, but never below tickets
          already sold or held.
        </p>
      </Panel>
    </div>
  );
}

function LineupTab({
  orgId,
  eventId,
  detail,
  onChange,
  onError,
}: {
  orgId: string;
  eventId: string;
  detail: EventDetailFull;
  onChange: () => void;
  onError: (m: string) => void;
}) {
  const api = useApi();
  const [searchEnabled, setSearchEnabled] = useState<boolean | null>(null);
  const [headliner, setHeadliner] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [name, setName] = useState('');
  const [spotify, setSpotify] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ searchEnabled: boolean }>('GET', `/orgs/${orgId}/artists/config`)
      .then((c) => setSearchEnabled(c.searchEnabled))
      .catch(() => setSearchEnabled(false));
  }, [api, orgId]);

  async function addBySpotify(spotifyArtistId: string) {
    try {
      await api('POST', `/orgs/${orgId}/events/${eventId}/performers`, { spotify: spotifyArtistId, headliner });
      setHeadliner(false);
      onChange();
    } catch (e) {
      onError((e as Error).message);
    }
  }

  async function addManual() {
    setBusy(true);
    try {
      await api('POST', `/orgs/${orgId}/events/${eventId}/performers`, {
        name,
        spotify: spotify.trim() || null,
        headliner,
      });
      setName('');
      setSpotify('');
      setHeadliner(false);
      onChange();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    try {
      await api('DELETE', `/orgs/${orgId}/events/${eventId}/performers/${id}`);
      onChange();
    } catch (e) {
      onError((e as Error).message);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <Panel>
        <PanelHeader title="Lineup" />
        {detail.performers.length === 0 ? (
          <Empty>No performers yet — add your first act below.</Empty>
        ) : (
          <div>
            {detail.performers.map((p) => (
              <div
                key={p.id}
                className="flex items-center gap-3 border-t border-border py-3 first:border-t-0"
              >
                {p.imageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element -- hotlinked Spotify CDN image
                  <img src={p.imageUrl} alt="" className="size-11 flex-none rounded-full object-cover" />
                ) : (
                  <span className="size-11 flex-none rounded-full bg-secondary" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-semibold">{p.name}</span>
                    {p.headliner && <Pill tone="live">Headliner</Pill>}
                  </div>
                  <div className="mt-0.5 truncate text-[12px] text-text-dim">
                    {p.genres && p.genres.length > 0
                      ? p.genres.slice(0, 3).join(' · ')
                      : p.spotifyArtistId
                        ? 'Spotify linked · top tracks play on the event page'
                        : 'No Spotify — name only'}
                  </div>
                </div>
                <StudioButton variant="ghost" onClick={() => remove(p.id)}>
                  Remove
                </StudioButton>
              </div>
            ))}
          </div>
        )}
      </Panel>

      <Panel>
        <PanelHeader title="Add a performer" />

        <label className="mb-3 flex w-fit cursor-pointer items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={headliner}
            onChange={(e) => setHeadliner(e.target.checked)}
            className="size-4 accent-primary"
          />
          Add as headliner (shown first)
        </label>

        {searchEnabled ? (
          <>
            <ArtistSearch orgId={orgId} onPick={(r) => addBySpotify(r.spotifyArtistId)} />
            <button
              onClick={() => setManualOpen((v) => !v)}
              className="mt-3 text-[13px] font-medium text-primary"
            >
              {manualOpen ? '− Hide manual entry' : '+ Add a non-music act manually'}
            </button>
          </>
        ) : (
          <p className="mb-2 text-[12px] text-text-dim">
            Spotify search isn’t configured. Add artists manually below — paste a Spotify artist link
            and their top tracks still play on the event page.
          </p>
        )}

        {(manualOpen || !searchEnabled) && (
          <div className="mt-3 border-t border-border pt-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Name" htmlFor="perf-name">
                <Input
                  id="perf-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="The Midnight"
                />
              </Field>
              <Field
                label="Spotify artist link (optional)"
                htmlFor="perf-spotify"
                hint="Paste the artist's Spotify link — their top songs auto-play on the event page."
              >
                <Input
                  id="perf-spotify"
                  value={spotify}
                  onChange={(e) => setSpotify(e.target.value)}
                  placeholder="https://open.spotify.com/artist/…"
                />
              </Field>
            </div>
            <StudioButton variant="ghost" disabled={busy || !name} onClick={addManual}>
              {busy ? 'Adding…' : 'Add performer'}
            </StudioButton>
          </div>
        )}
      </Panel>
    </div>
  );
}

// Debounced Spotify artist typeahead (full-API mode). Picking a result adds the performer; the API
// fills name/image/genres server-side from the artist id.
function ArtistSearch({ orgId, onPick }: { orgId: string; onPick: (r: ArtistSearchResult) => void }) {
  const api = useApi();
  const [q, setQ] = useState('');
  const [results, setResults] = useState<ArtistSearchResult[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      setResults([]);
      return;
    }
    setLoading(true);
    const t = setTimeout(() => {
      api<ArtistSearchResult[]>('GET', `/orgs/${orgId}/artists/search?q=${encodeURIComponent(term)}`)
        .then(setResults)
        .catch(() => setResults([]))
        .finally(() => setLoading(false));
    }, 300);
    return () => clearTimeout(t);
  }, [q, api, orgId]);

  return (
    <div>
      <Input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Search Spotify for an artist…"
      />
      {loading && <p className="mt-2 text-[12px] text-text-dim">Searching…</p>}
      {results.length > 0 && (
        <div className="mt-2 max-h-72 overflow-y-auto rounded-xl border border-border">
          {results.map((r) => (
            <button
              key={r.spotifyArtistId}
              onClick={() => {
                onPick(r);
                setQ('');
                setResults([]);
              }}
              className="flex w-full items-center gap-3 border-t border-border p-2.5 text-left hover:bg-secondary first:border-t-0"
            >
              {r.imageUrl ? (
                // eslint-disable-next-line @next/next/no-img-element -- hotlinked Spotify CDN image
                <img src={r.imageUrl} alt="" className="size-10 flex-none rounded-full object-cover" />
              ) : (
                <span className="size-10 flex-none rounded-full bg-secondary" />
              )}
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold">{r.name}</span>
                <span className="block truncate text-[12px] text-text-dim">
                  {r.genres.slice(0, 3).join(' · ') || 'artist'}
                </span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function EntryTab({
  orgId,
  eventId,
  onError,
}: {
  orgId: string;
  eventId: string;
  onError: (m: string) => void;
}) {
  const api = useApi();
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function generate() {
    setBusy(true);
    onError('');
    try {
      const { token } = await api<{ id: string; token: string }>(
        'POST',
        `/orgs/${orgId}/events/${eventId}/scan-tokens`,
        { label: 'Door scanner link' },
      );
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      setLink(`${origin}/scan?org=${orgId}&event=${eventId}#token=${token}`);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel>
      <PanelHeader title="Door scanner" />
      <p className="mb-3 text-sm text-muted-foreground">
        Generate a link for gate staff. Opening it on a phone loads the offline-capable scanner,
        scoped to this event. The link holds a secret token shown only once — share it securely and
        re-generate if it leaks.
      </p>
      <StudioButton variant="ghost" onClick={generate} disabled={busy}>
        {busy ? 'Generating…' : 'Generate scan link'}
      </StudioButton>
      {link && (
        <div className="mt-3">
          <input
            readOnly
            value={link}
            onFocus={(e) => e.currentTarget.select()}
            className="w-full rounded-[10px] border border-input bg-background px-3 py-2 font-mono text-[12px] outline-none"
          />
          <p className="mt-1.5 text-[12px] text-text-dim">
            <a href={link} target="_blank" rel="noreferrer" className="text-primary">
              Open scanner ↗
            </a>{' '}
            · copy this now — it won’t be shown again.
          </p>
        </div>
      )}
    </Panel>
  );
}

function CancelPanel({
  orgId,
  eventId,
  onCancelled,
  onError,
}: {
  orgId: string;
  eventId: string;
  onCancelled: () => void;
  onError: (m: string) => void;
}) {
  const api = useApi();
  const [busy, setBusy] = useState(false);

  async function cancelEvent() {
    if (
      !window.confirm(
        'Cancel this event? Every buyer is refunded in full and their tickets revoked. This cannot be undone.',
      )
    )
      return;
    setBusy(true);
    try {
      await api('POST', `/orgs/${orgId}/events/${eventId}/cancel`, {});
      onCancelled();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-4 rounded-2xl border border-destructive/30 bg-destructive/5 p-5">
      <h3 className="mb-1 text-base font-bold">Cancel event</h3>
      <p className="mb-3 text-sm text-muted-foreground">
        Cancels the event and refunds every buyer in full, revoking their tickets. This cannot be
        undone.
      </p>
      <StudioButton variant="danger" disabled={busy} onClick={cancelEvent}>
        {busy ? 'Cancelling…' : 'Cancel event'}
      </StudioButton>
    </div>
  );
}

// ── Details (edit) ────────────────────────────────────────────────────────────
function DetailsTab({
  orgId,
  event,
  onSaved,
  onError,
}: {
  orgId: string;
  event: OrganizerEvent;
  onSaved: () => void;
  onError: (m: string) => void;
}) {
  const api = useApi();
  const upload = useUpload();
  const [uploading, setUploading] = useState(false);
  const [subtitle, setSubtitle] = useState(event.subtitle ?? '');
  const [description, setDescription] = useState(event.description ?? '');
  const [imageUrl, setImageUrl] = useState(event.imageUrl ?? '');
  const [category, setCategory] = useState(event.category ?? '');
  const [ageRestriction, setAgeRestriction] = useState<AgeRestriction | ''>(event.ageRestriction ?? '');
  const [venueId, setVenueId] = useState(event.venueId ?? '');
  const [doorsAt, setDoorsAt] = useState(event.doorsAt ? event.doorsAt.slice(0, 16) : '');
  const [startsAt, setStartsAt] = useState(event.startsAt ? event.startsAt.slice(0, 16) : '');
  const [timezone, setTimezone] = useState(event.timezone ?? 'America/New_York');
  const [refundPolicy, setRefundPolicy] = useState(event.refundPolicy ?? '');
  const [infoSections, setInfoSections] = useState<EventInfoSection[]>(event.infoSections ?? []);
  const [busy, setBusy] = useState(false);

  async function onPickImage(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const { url } = await upload(`/orgs/${orgId}/uploads/event-image`, file);
      setImageUrl(url);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  }

  function setSection(i: number, patch: Partial<EventInfoSection>) {
    setInfoSections((prev) => prev.map((s, idx) => (idx === i ? { ...s, ...patch } : s)));
  }

  async function save() {
    setBusy(true);
    try {
      await api('PATCH', `/orgs/${orgId}/events/${event.id}`, {
        subtitle: subtitle.trim() || null,
        description: description || null,
        imageUrl: imageUrl.trim() || null,
        category: category || null,
        ageRestriction: ageRestriction || null,
        venueId: venueId || null,
        doorsAt: doorsAt ? new Date(doorsAt).toISOString() : null,
        startsAt: startsAt ? new Date(startsAt).toISOString() : null,
        timezone: timezone || null,
        refundPolicy: refundPolicy.trim() || null,
        infoSections,
      });
      onSaved();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <Panel>
        <PanelHeader title="Details" />
        <Field label="Tagline" htmlFor="d-sub">
          <Input
            id="d-sub"
            value={subtitle}
            onChange={(e) => setSubtitle(e.target.value)}
            placeholder="One night only · three stages"
          />
        </Field>
        <Field label="Description" htmlFor="d-desc">
          <Textarea id="d-desc" rows={4} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>

        <Field label="Cover image" hint="PNG/JPG/WebP, or paste a URL below.">
          <div className="flex items-center gap-3">
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              disabled={uploading}
              onChange={onPickImage}
              className="text-sm text-muted-foreground file:mr-3 file:rounded-lg file:border-0 file:bg-secondary file:px-3 file:py-1.5 file:text-foreground"
            />
            {uploading && <span className="text-sm text-text-dim">Uploading…</span>}
          </div>
        </Field>
        <Input
          type="url"
          value={imageUrl}
          onChange={(e) => setImageUrl(e.target.value)}
          placeholder="…or paste an image URL"
        />
        {imageUrl.trim() !== '' && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={imageUrl} alt="Cover preview" className="mt-2 max-h-32 rounded-xl object-cover" />
        )}

        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Field label="Category" htmlFor="d-cat">
            <Select id="d-cat" value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">— none —</option>
              {EVENT_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c[0].toUpperCase() + c.slice(1)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Age restriction" htmlFor="d-age">
            <Select
              id="d-age"
              value={ageRestriction}
              onChange={(e) => setAgeRestriction(e.target.value as AgeRestriction | '')}
            >
              <option value="">— unspecified —</option>
              {(Object.keys(AGE_RESTRICTION_LABELS) as AgeRestriction[]).map((a) => (
                <option key={a} value={a}>
                  {AGE_RESTRICTION_LABELS[a]}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        <VenuePicker orgId={orgId} value={venueId} onChange={setVenueId} onError={onError} />

        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Doors open" htmlFor="d-doors">
            <Input id="d-doors" type="datetime-local" value={doorsAt} onChange={(e) => setDoorsAt(e.target.value)} />
          </Field>
          <Field label="Starts at" htmlFor="d-starts">
            <Input id="d-starts" type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
          </Field>
          <Field label="Timezone (IANA)" htmlFor="d-tz">
            <Input id="d-tz" value={timezone} onChange={(e) => setTimezone(e.target.value)} placeholder="America/New_York" />
          </Field>
        </div>

        <Field label="Refund policy" htmlFor="d-refund">
          <Textarea
            id="d-refund"
            rows={2}
            value={refundPolicy}
            onChange={(e) => setRefundPolicy(e.target.value)}
            placeholder="e.g. All sales final. Refunds up to 7 days before the event."
          />
        </Field>

        <label className="mb-1 block text-[13px] font-medium">Info sections (FAQ, parking…)</label>
        {infoSections.map((s, i) => (
          <div key={i} className="mb-2 rounded-xl border border-border p-3">
            <Input
              value={s.heading}
              onChange={(e) => setSection(i, { heading: e.target.value })}
              placeholder="Heading (e.g. Parking)"
            />
            <Textarea
              rows={2}
              className="mt-2"
              value={s.body}
              onChange={(e) => setSection(i, { body: e.target.value })}
              placeholder="Details…"
            />
            <StudioButton
              variant="ghost"
              className="mt-2"
              onClick={() => setInfoSections((prev) => prev.filter((_, idx) => idx !== i))}
            >
              Remove
            </StudioButton>
          </div>
        ))}
        <StudioButton
          variant="ghost"
          onClick={() => setInfoSections((prev) => [...prev, { heading: '', body: '' }])}
        >
          + Add info section
        </StudioButton>

        <div className="mt-4">
          <StudioButton disabled={busy} onClick={save}>
            {busy ? 'Saving…' : 'Save details'}
          </StudioButton>
        </div>
      </Panel>
    </div>
  );
}

function VenuePicker({
  orgId,
  value,
  onChange,
  onError,
}: {
  orgId: string;
  value: string;
  onChange: (id: string) => void;
  onError: (m: string) => void;
}) {
  const api = useApi();
  const [venues, setVenues] = useState<Venue[]>([]);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [city, setCity] = useState('');
  const [region, setRegion] = useState('');

  const loadVenues = useCallback(() => {
    api<Venue[]>('GET', `/orgs/${orgId}/venues`)
      .then(setVenues)
      .catch((e) => onError((e as Error).message));
  }, [api, orgId, onError]);
  useEffect(() => {
    loadVenues();
  }, [loadVenues]);

  async function addVenue() {
    try {
      const v = await api<Venue>('POST', `/orgs/${orgId}/venues`, {
        name,
        city: city || null,
        region: region || null,
      });
      setName('');
      setCity('');
      setRegion('');
      setAdding(false);
      loadVenues();
      onChange(v.id);
    } catch (e) {
      onError((e as Error).message);
    }
  }

  // From Google Places: clean, validated address + city/state/country + lat/lng + place id.
  async function addVenueFromPlace(p: PlaceResult) {
    try {
      const v = await api<Venue>('POST', `/orgs/${orgId}/venues`, {
        name: p.name,
        address1: p.address1,
        city: p.city,
        region: p.region,
        postalCode: p.postalCode,
        country: p.country,
        latitude: p.latitude,
        longitude: p.longitude,
        googlePlaceId: p.googlePlaceId,
      });
      setAdding(false);
      loadVenues();
      onChange(v.id);
    } catch (e) {
      onError((e as Error).message);
    }
  }

  return (
    <Field label="Venue">
      <Select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">— no venue —</option>
        {venues.map((v) => (
          <option key={v.id} value={v.id}>
            {v.name}
            {v.city ? ` · ${v.city}${v.region ? `, ${v.region}` : ''}` : ''}
          </option>
        ))}
      </Select>
      {adding ? (
        placesEnabled ? (
          <div className="mt-2">
            <PlaceAutocomplete onSelect={addVenueFromPlace} />
            <p className="mt-1.5 text-[11px] text-muted-foreground">
              Search and pick a venue — name, address, city/state, and map location fill in
              automatically.
            </p>
          </div>
        ) : (
          <div className="mt-2 grid gap-2 sm:grid-cols-[2fr_1fr_1fr_auto] sm:items-end">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="The Fillmore" />
            <Input value={city} onChange={(e) => setCity(e.target.value)} placeholder="San Francisco" />
            <Input value={region} onChange={(e) => setRegion(e.target.value)} placeholder="CA" />
            <StudioButton variant="ghost" disabled={!name} onClick={addVenue}>
              Add
            </StudioButton>
          </div>
        )
      ) : (
        <button onClick={() => setAdding(true)} className="mt-1.5 text-[13px] text-primary">
          + Add a venue
        </button>
      )}
    </Field>
  );
}
