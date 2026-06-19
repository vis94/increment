'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useApi } from '@/lib/useApi';
import type { OrganizerEvent } from '@/lib/types';

export function EventList({ orgId }: { orgId: string }) {
  const api = useApi();
  const [events, setEvents] = useState<OrganizerEvent[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api<OrganizerEvent[]>('GET', `/orgs/${orgId}/events`)
      .then(setEvents)
      .catch((e) => setError((e as Error).message));
  }, [api, orgId]);

  useEffect(() => {
    load();
  }, [load]);

  async function createEvent() {
    setBusy(true);
    setError(null);
    try {
      await api<OrganizerEvent>('POST', `/orgs/${orgId}/events`, { title, slug });
      setTitle('');
      setSlug('');
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <p className="muted">
        <Link href="/dashboard">← All organizations</Link>
      </p>
      <h1>Events</h1>
      {error && <p className="error">{error}</p>}
      {!events ? (
        <p className="muted">Loading…</p>
      ) : events.length === 0 ? (
        <p className="muted">No events yet — create your first below.</p>
      ) : (
        events.map((e) => (
          <Link key={e.id} href={`/dashboard/${orgId}/events/${e.id}`} style={{ color: 'inherit' }}>
            <div className="card" style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>
                <strong>{e.title}</strong>
                <span className="muted"> /{e.slug}</span>
              </span>
              <span className={`badge ${e.status === 'PUBLISHED' ? 'live' : ''}`}>{e.status}</span>
            </div>
          </Link>
        ))
      )}

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Create an event</h3>
        <label htmlFor="title">Title</label>
        <input id="title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Summer Festival" />
        <label htmlFor="slug">Slug</label>
        <input
          id="slug"
          value={slug}
          onChange={(e) => setSlug(e.target.value.toLowerCase())}
          placeholder="summer-festival"
        />
        <div style={{ marginTop: '1rem' }}>
          <button className="btn" disabled={busy || !title || !slug} onClick={createEvent}>
            {busy ? 'Creating…' : 'Create event'}
          </button>
        </div>
      </div>
    </>
  );
}
