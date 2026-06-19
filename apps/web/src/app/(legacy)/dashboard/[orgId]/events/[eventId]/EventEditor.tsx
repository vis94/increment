'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useApi, useUpload } from '@/lib/useApi';
import { formatCents } from '@/lib/money';
import {
  AGE_RESTRICTION_LABELS,
  EVENT_CATEGORIES,
  type AgeRestriction,
  type EventDetail,
  type EventInfoSection,
  type OrganizerEvent,
  type Venue,
} from '@/lib/types';
import { EventSales } from './EventSales';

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
      const msg = (e as Error).message;
      // Phase 5 gate: org hasn't completed Stripe Connect KYC yet (charges_enabled false).
      setError(
        msg === 'org.charges_not_enabled'
          ? 'Finish payout setup before publishing — set up payouts on your Events dashboard.'
          : msg,
      );
    }
  }

  async function cancelEvent() {
    if (!window.confirm('Cancel this event? Every buyer is refunded in full and their tickets are revoked. This cannot be undone.')) return;
    setError(null);
    setNotice(null);
    try {
      await api('POST', `/orgs/${orgId}/events/${eventId}/cancel`, {});
      setNotice('Event cancelled — buyers are being refunded and tickets revoked.');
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

      {event.status === 'CANCELLED' ? (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Cancelled</h3>
          <p className="muted">This event is cancelled. Buyers have been refunded and their tickets revoked.</p>
        </div>
      ) : (
        <>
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

          {published && <EventSales orgId={orgId} eventId={eventId} />}

          <div className="card">
            <h3 style={{ marginTop: 0 }}>Cancel event</h3>
            <p className="muted">
              Cancels the event and refunds every buyer in full, revoking their tickets. This cannot be undone.
            </p>
            <button className="btn secondary" onClick={cancelEvent}>
              Cancel event
            </button>
          </div>
        </>
      )}

      <DoorScanner orgId={orgId} eventId={eventId} onError={setError} />
    </>
  );
}

// Generates an event-scoped scan token (ADR-008) and the deep link door staff open on the
// scanner PWA. The token is shown ONCE — only its hash is stored server-side.
function DoorScanner({ orgId, eventId, onError }: { orgId: string; eventId: string; onError: (m: string) => void }) {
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
    <div className="card">
      <h3 style={{ marginTop: 0 }}>Door scanner</h3>
      <p className="muted">
        Generate a link for gate staff. Opening it on a phone loads the offline-capable scanner, scoped
        to this event. The link holds a secret token shown only once — share it securely and re-generate
        if it leaks.
      </p>
      <button className="btn" onClick={generate} disabled={busy}>
        {busy ? 'Generating…' : 'Generate scan link'}
      </button>
      {link && (
        <div style={{ marginTop: 12 }}>
          <input
            readOnly
            value={link}
            onFocus={(e) => e.currentTarget.select()}
            style={{ width: '100%', fontFamily: 'monospace', fontSize: 12 }}
          />
          <p className="muted" style={{ marginTop: 6 }}>
            <a href={link} target="_blank" rel="noreferrer">Open scanner ↗</a> · copy this now — it won&apos;t be shown again.
          </p>
        </div>
      )}
    </div>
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
  const upload = useUpload();
  const [uploading, setUploading] = useState(false);
  const [subtitle, setSubtitle] = useState(event.subtitle ?? '');
  const [description, setDescription] = useState(event.description ?? '');
  const [imageUrl, setImageUrl] = useState(event.imageUrl ?? '');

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
      e.target.value = ''; // allow re-picking the same file
    }
  }
  const [category, setCategory] = useState(event.category ?? '');
  const [ageRestriction, setAgeRestriction] = useState<AgeRestriction | ''>(event.ageRestriction ?? '');
  const [venueId, setVenueId] = useState(event.venueId ?? '');
  const [doorsAt, setDoorsAt] = useState(event.doorsAt ? event.doorsAt.slice(0, 16) : '');
  const [startsAt, setStartsAt] = useState(event.startsAt ? event.startsAt.slice(0, 16) : '');
  const [timezone, setTimezone] = useState(event.timezone ?? 'America/New_York');
  const [refundPolicy, setRefundPolicy] = useState(event.refundPolicy ?? '');
  const [infoSections, setInfoSections] = useState<EventInfoSection[]>(event.infoSections ?? []);
  const [busy, setBusy] = useState(false);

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
    <div className="card">
      <h3 style={{ marginTop: 0 }}>Details</h3>
      <label htmlFor="subtitle">Tagline</label>
      <input
        id="subtitle"
        value={subtitle}
        onChange={(e) => setSubtitle(e.target.value)}
        placeholder="One night only · three stages"
      />
      <label htmlFor="desc">Description</label>
      <textarea id="desc" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
      <label htmlFor="imgfile">Cover image</label>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <input
          id="imgfile"
          type="file"
          accept="image/png,image/jpeg,image/webp"
          disabled={uploading}
          onChange={onPickImage}
          style={{ width: 'auto' }}
        />
        {uploading && <span className="muted">Uploading…</span>}
      </div>
      <input
        id="img"
        type="url"
        value={imageUrl}
        onChange={(e) => setImageUrl(e.target.value)}
        placeholder="…or paste an image URL"
        style={{ marginTop: 6 }}
      />
      {imageUrl.trim() !== '' && (
        // eslint-disable-next-line @next/next/no-img-element -- organizer-supplied arbitrary URL
        <img
          src={imageUrl}
          alt="Cover preview"
          style={{ marginTop: 8, maxHeight: 120, borderRadius: 8, objectFit: 'cover' }}
        />
      )}
      <div className="row">
        <div>
          <label htmlFor="category">Category</label>
          <select id="category" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">— none —</option>
            {EVENT_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c[0].toUpperCase() + c.slice(1)}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="age">Age restriction</label>
          <select
            id="age"
            value={ageRestriction}
            onChange={(e) => setAgeRestriction(e.target.value as AgeRestriction | '')}
          >
            <option value="">— unspecified —</option>
            {(Object.keys(AGE_RESTRICTION_LABELS) as AgeRestriction[]).map((a) => (
              <option key={a} value={a}>
                {AGE_RESTRICTION_LABELS[a]}
              </option>
            ))}
          </select>
        </div>
      </div>

      <VenuePicker orgId={orgId} value={venueId} onChange={setVenueId} onError={onError} />

      <div className="row">
        <div>
          <label htmlFor="doors">Doors open</label>
          <input id="doors" type="datetime-local" value={doorsAt} onChange={(e) => setDoorsAt(e.target.value)} />
        </div>
        <div>
          <label htmlFor="starts">Starts at</label>
          <input id="starts" type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
        </div>
        <div>
          <label htmlFor="tz">Timezone (IANA)</label>
          <input id="tz" value={timezone} onChange={(e) => setTimezone(e.target.value)} placeholder="America/New_York" />
        </div>
      </div>

      <label htmlFor="refund">Refund policy</label>
      <textarea
        id="refund"
        rows={2}
        value={refundPolicy}
        onChange={(e) => setRefundPolicy(e.target.value)}
        placeholder="e.g. All sales final. Refunds available up to 7 days before the event."
      />

      <label style={{ marginBottom: 4 }}>Info sections (FAQ, parking, accessibility…)</label>
      {infoSections.map((s, i) => (
        <div key={i} className="card" style={{ background: 'var(--bg)', padding: '0.75rem', marginBottom: 8 }}>
          <input
            value={s.heading}
            onChange={(e) => setSection(i, { heading: e.target.value })}
            placeholder="Heading (e.g. Parking)"
          />
          <textarea
            rows={2}
            style={{ marginTop: 6 }}
            value={s.body}
            onChange={(e) => setSection(i, { body: e.target.value })}
            placeholder="Details…"
          />
          <button
            className="btn secondary"
            style={{ marginTop: 6 }}
            onClick={() => setInfoSections((prev) => prev.filter((_, idx) => idx !== i))}
          >
            Remove
          </button>
        </div>
      ))}
      <button
        className="btn secondary"
        onClick={() => setInfoSections((prev) => [...prev, { heading: '', body: '' }])}
      >
        + Add info section
      </button>

      <div style={{ marginTop: '1rem' }}>
        <button className="btn" disabled={busy} onClick={save}>
          {busy ? 'Saving…' : 'Save details'}
        </button>
      </div>
    </div>
  );
}

// Venue selector for the event. Lists the org's venues and lets the organizer add a new one
// inline (reused across their events). Selecting a venue only stages it — "Save details" persists.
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

  return (
    <div>
      <label htmlFor="venue">Venue</label>
      <select id="venue" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">— no venue —</option>
        {venues.map((v) => (
          <option key={v.id} value={v.id}>
            {v.name}
            {v.city ? ` · ${v.city}${v.region ? `, ${v.region}` : ''}` : ''}
          </option>
        ))}
      </select>
      {adding ? (
        <div className="row" style={{ marginTop: 8, alignItems: 'flex-end' }}>
          <div>
            <label htmlFor="vname">Name</label>
            <input id="vname" value={name} onChange={(e) => setName(e.target.value)} placeholder="The Fillmore" />
          </div>
          <div>
            <label htmlFor="vcity">City</label>
            <input id="vcity" value={city} onChange={(e) => setCity(e.target.value)} placeholder="San Francisco" />
          </div>
          <div>
            <label htmlFor="vregion">State</label>
            <input id="vregion" value={region} onChange={(e) => setRegion(e.target.value)} placeholder="CA" />
          </div>
          <div>
            <button className="btn secondary" disabled={!name} onClick={addVenue}>
              Add
            </button>
          </div>
        </div>
      ) : (
        <p className="muted" style={{ marginTop: 6 }}>
          <a onClick={() => setAdding(true)} style={{ cursor: 'pointer' }}>
            + Add a venue
          </a>
        </p>
      )}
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
