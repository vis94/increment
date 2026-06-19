'use client';

import { useCallback, useEffect, useState } from 'react';
import { useApi } from '@/lib/useApi';
import type { AdminOrg, AuditEntry, Me } from '@/lib/types';

// Platform-admin console (Phase 6, ADR-012): org lookup, suspend/unsuspend, fee override, and the
// append-only audit log. Acts through the /admin API (which audit-logs every privileged write).
export function AdminConsole() {
  const api = useApi();
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<Me>('GET', '/me').then(setMe).catch((e) => setError((e as Error).message));
  }, [api]);

  if (error) return <p className="error">{error}</p>;
  if (!me) return <p className="muted">Loading…</p>;
  if (!me.isPlatformAdmin) {
    return (
      <div className="card">
        <h1>Admin</h1>
        <p className="muted">You don&apos;t have access to the platform-admin console.</p>
      </div>
    );
  }

  return (
    <>
      <h1>Platform admin</h1>
      <OrgAdmin />
      <AuditLog />
    </>
  );
}

function OrgAdmin() {
  const api = useApi();
  const [query, setQuery] = useState('');
  const [orgs, setOrgs] = useState<AdminOrg[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    (q = '') => {
      api<AdminOrg[]>('GET', `/admin/orgs${q ? `?query=${encodeURIComponent(q)}` : ''}`)
        .then(setOrgs)
        .catch((e) => setError((e as Error).message));
    },
    [api],
  );

  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="card">
      <h3 style={{ marginTop: 0 }}>Organizations</h3>
      {error && <p className="error">{error}</p>}
      <div style={{ display: 'flex', gap: 8 }}>
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by name or slug" />
        <button className="btn secondary" onClick={() => load(query)}>
          Search
        </button>
      </div>
      <div style={{ marginTop: 16 }}>
        {!orgs ? (
          <p className="muted">Loading…</p>
        ) : orgs.length === 0 ? (
          <p className="muted">No organizations found.</p>
        ) : (
          orgs.map((o) => <OrgCard key={o.id} org={o} onChanged={() => load(query)} />)
        )}
      </div>
    </div>
  );
}

function OrgCard({ org, onChanged }: { org: AdminOrg; onChanged: () => void }) {
  const api = useApi();
  const [feeBps, setFeeBps] = useState(org.feeBps?.toString() ?? '');
  const [feeFlat, setFeeFlat] = useState(org.feeFlatCents?.toString() ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const suspended = !!org.suspendedAt;

  return (
    <div className="card" style={{ background: 'var(--bg)' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
        <strong style={{ flex: 1 }}>
          {org.name} <span className="muted">/{org.slug}</span>
        </strong>
        {suspended ? (
          <span className="badge" style={{ background: 'var(--danger)', color: '#fff' }}>
            suspended
          </span>
        ) : org.chargesEnabled ? (
          <span className="badge">selling</span>
        ) : (
          <span className="badge">not onboarded</span>
        )}
      </div>
      {error && <p className="error">{error}</p>}

      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', marginTop: 12, flexWrap: 'wrap' }}>
        <div>
          <label>Fee bps</label>
          <input style={{ width: 100 }} value={feeBps} onChange={(e) => setFeeBps(e.target.value)} placeholder="default" />
        </div>
        <div>
          <label>Fee flat (¢)</label>
          <input style={{ width: 100 }} value={feeFlat} onChange={(e) => setFeeFlat(e.target.value)} placeholder="default" />
        </div>
        <button
          className="btn secondary"
          disabled={busy}
          onClick={() =>
            run(() =>
              api('PATCH', `/admin/orgs/${org.id}/fee`, {
                feeBps: feeBps === '' ? null : Number(feeBps),
                feeFlatCents: feeFlat === '' ? null : Number(feeFlat),
              }),
            )
          }
        >
          Save fee
        </button>
        {suspended ? (
          <button className="btn" disabled={busy} onClick={() => run(() => api('POST', `/admin/orgs/${org.id}/unsuspend`))}>
            Unsuspend
          </button>
        ) : (
          <button
            className="btn"
            disabled={busy}
            onClick={() =>
              run(() => api('POST', `/admin/orgs/${org.id}/suspend`, { reason: window.prompt('Reason for suspension?') ?? '' }))
            }
          >
            Suspend
          </button>
        )}
      </div>
      {suspended && org.suspendedReason && <p className="muted" style={{ marginTop: 8 }}>Reason: {org.suspendedReason}</p>}
    </div>
  );
}

function AuditLog() {
  const api = useApi();
  const [rows, setRows] = useState<AuditEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<AuditEntry[]>('GET', '/admin/audit?limit=50')
      .then(setRows)
      .catch((e) => setError((e as Error).message));
  }, [api]);

  return (
    <div className="card">
      <h3 style={{ marginTop: 0 }}>Audit log</h3>
      {error && <p className="error">{error}</p>}
      {!rows ? (
        <p className="muted">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="muted">No audit entries.</p>
      ) : (
        <table style={{ width: '100%', fontSize: 14 }}>
          <thead>
            <tr style={{ textAlign: 'left' }}>
              <th>When</th>
              <th>Action</th>
              <th>Actor</th>
              <th>Target</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="muted">{r.createdAt ? new Date(r.createdAt).toLocaleString() : '—'}</td>
                <td><code>{r.action}</code></td>
                <td className="muted">{r.actorType ?? '—'}{r.actorUserId ? ` ${r.actorUserId.slice(0, 8)}` : ''}</td>
                <td className="muted">{r.targetType ?? '—'}{r.targetId ? ` ${r.targetId.slice(0, 8)}` : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
