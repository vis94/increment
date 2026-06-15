'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useApi } from '@/lib/useApi';
import { formatCents } from '@/lib/money';
import type { EventDetail, OrganizerEvent } from '@/lib/types';

export function EventEditor({ orgId, eventId }: { orgId: string; eventId: string }) {
  const api = useApi();
  const [detail, setDetail] = useState<EventDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(() => {
    api<EventDetail>('GET', `/orgs/${orgId}/events/${eventId}`)
      .then(setDetail)
      .catch((e) => setError((e as Error).message));
  }, [api, orgId, eventId]);

  useEffect(() => {
    load();
  }, [load]);

  if (error && !detail) return <p className="error">{error}</p>;
  if (!detail) return <p className="muted">Loading…</p>;

  const { event } = detail;
  const published = event.status === 'PUBLISHED';

  async function publish() {
    setError(null);
    setNotice(null);
    try {
      await api<OrganizerEvent>('POST', `/orgs/${orgId}/events/${eventId}/publish`, {});
      setNotice('Event published — it is now live and on sale.');
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <>
      <p className="muted">
        <Link href={`/dashboard/${orgId}`}>← Events</Link>
      </p>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h1 style={{ marginBottom: 0 }}>{event.title}</h1>
        <span className={`badge ${published ? 'live' : ''}`}>{event.status}</span>
      </div>
      {published && (
        <p className="muted">On sale now — public page: /e/&lt;your-org-slug&gt;/{event.slug}</p>
      )}
      {error && <p className="error">{error}</p>}
      {notice && <p className="success">{notice}</p>}

      <EventDetailsForm orgId={orgId} event={event} onSaved={load} onError={setError} />
      <TicketTypes detail={detail} orgId={orgId} eventId={eventId} onChange={load} onError={setError} />

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Publish</h3>
        <p className="muted">
          Publishing seeds ticket inventory and puts the event on sale. It needs at least one active
          ticket type, a start time, and a timezone.
        </p>
        <button className="btn" onClick={publish}>
          {published ? 'Re-publish (sync)' : 'Publish event'}
        </button>
      </div>
    </>
  );
}

function EventDetailsForm({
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
  const [description, setDescription] = useState(event.description ?? '');
  const [startsAt, setStartsAt] = useState(event.startsAt ? event.startsAt.slice(0, 16) : '');
  const [timezone, setTimezone] = useState(event.timezone ?? 'America/New_York');
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    try {
      await api('PATCH', `/orgs/${orgId}/events/${event.id}`, {
        description: description || null,
        startsAt: startsAt ? new Date(startsAt).toISOString() : null,
        timezone: timezone || null,
      });
      onSaved();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card">
      <h3 style={{ marginTop: 0 }}>Details</h3>
      <label htmlFor="desc">Description</label>
      <textarea id="desc" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
      <div className="row">
        <div>
          <label htmlFor="starts">Starts at</label>
          <input id="starts" type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
        </div>
        <div>
          <label htmlFor="tz">Timezone (IANA)</label>
          <input id="tz" value={timezone} onChange={(e) => setTimezone(e.target.value)} placeholder="America/New_York" />
        </div>
      </div>
      <div style={{ marginTop: '1rem' }}>
        <button className="btn secondary" disabled={busy} onClick={save}>
          {busy ? 'Saving…' : 'Save details'}
        </button>
      </div>
    </div>
  );
}

function TicketTypes({
  detail,
  orgId,
  eventId,
  onChange,
  onError,
}: {
  detail: EventDetail;
  orgId: string;
  eventId: string;
  onChange: () => void;
  onError: (m: string) => void;
}) {
  const api = useApi();
  const [name, setName] = useState('');
  const [price, setPrice] = useState(''); // dollars; converted to cents on submit (INV-5)
  const [qty, setQty] = useState('');
  const [busy, setBusy] = useState(false);

  async function add() {
    setBusy(true);
    try {
      await api('POST', `/orgs/${orgId}/events/${eventId}/ticket-types`, {
        name,
        priceCents: Math.round(parseFloat(price || '0') * 100),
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
    <div className="card">
      <h3 style={{ marginTop: 0 }}>Ticket types</h3>
      {detail.ticketTypes.length === 0 ? (
        <p className="muted">No ticket types yet — add at least one before publishing.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Price</th>
              <th>Capacity</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {detail.ticketTypes.map((t) => (
              <tr key={t.id}>
                <td>{t.name}</td>
                <td>{formatCents(t.priceCents, t.currency)}</td>
                <td>{t.quantityTotal}</td>
                <td>{t.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <div className="row" style={{ marginTop: '1rem', alignItems: 'flex-end' }}>
        <div>
          <label htmlFor="ttname">Name</label>
          <input id="ttname" value={name} onChange={(e) => setName(e.target.value)} placeholder="General Admission" />
        </div>
        <div>
          <label htmlFor="ttprice">Price (USD)</label>
          <input id="ttprice" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="50.00" />
        </div>
        <div>
          <label htmlFor="ttqty">Capacity</label>
          <input id="ttqty" inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} placeholder="100" />
        </div>
      </div>
      <div style={{ marginTop: '1rem' }}>
        <button className="btn secondary" disabled={busy || !name || !price || !qty} onClick={add}>
          {busy ? 'Adding…' : 'Add ticket type'}
        </button>
      </div>
    </div>
  );
}
