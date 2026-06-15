'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useApi } from '@/lib/useApi';
import type { Me, Org } from '@/lib/types';

// Client UI for the dashboard home. Rendered ONLY by the server page when Clerk is configured,
// so useApi()/useAuth() always run inside a mounted ClerkProvider.
export function OrgList() {
  const api = useApi();
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api<Me>('GET', '/me')
      .then(setMe)
      .catch((e) => setError((e as Error).message));
  }, [api]);

  useEffect(() => {
    load();
  }, [load]);

  async function createOrg() {
    setBusy(true);
    setError(null);
    try {
      await api<Org>('POST', '/orgs', { name, slug });
      setName('');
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
      <h1>Your organizations</h1>
      {error && <p className="error">{error}</p>}
      {!me ? (
        <p className="muted">Loading…</p>
      ) : me.organizations.length === 0 ? (
        <p className="muted">You don't have an organization yet — create one below to start selling.</p>
      ) : (
        me.organizations.map((o) => (
          <Link key={o.id} href={`/dashboard/${o.id}`} style={{ color: 'inherit' }}>
            <div className="card">
              <strong>{o.name}</strong>
              <div className="muted">/{o.slug}</div>
            </div>
          </Link>
        ))
      )}

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Create an organization</h3>
        <label htmlFor="name">Name</label>
        <input id="name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Acme Events" />
        <label htmlFor="slug">Slug (used in URLs)</label>
        <input
          id="slug"
          value={slug}
          onChange={(e) => setSlug(e.target.value.toLowerCase())}
          placeholder="acme-events"
        />
        <div style={{ marginTop: '1rem' }}>
          <button className="btn" disabled={busy || !name || !slug} onClick={createOrg}>
            {busy ? 'Creating…' : 'Create organization'}
          </button>
        </div>
      </div>
    </>
  );
}
