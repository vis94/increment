'use client';

import { useCallback, useEffect, useState } from 'react';
import { useApi } from '@/lib/useApi';
import type { OrgInvitation } from '@/lib/types';

// Roles an owner/manager may invite a teammate into (mirrors INVITABLE_ORG_ROLES on the API).
const ROLE_OPTIONS = [
  { key: 'org.manager', label: 'Manager (run events, refunds)' },
  { key: 'org.staff', label: 'Staff (view + door scan)' },
  { key: 'org.scanner', label: 'Door scanner (scan only)' },
];

// Organizer team management (Phase 6) — invite teammates to a role, see pending invites, revoke.
// Requires org:manage_members (the API enforces it; this UI just surfaces it). The claim link is
// shown once, right after creating an invite (the token is never returned by the list endpoint).
export function TeamPanel({ orgId }: { orgId: string }) {
  const api = useApi();
  const [invites, setInvites] = useState<OrgInvitation[] | null>(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState(ROLE_OPTIONS[0].key);
  const [error, setError] = useState<string | null>(null);
  const [claimLink, setClaimLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api<OrgInvitation[]>('GET', `/orgs/${orgId}/invitations`)
      .then(setInvites)
      .catch((e) => setError((e as Error).message));
  }, [api, orgId]);

  useEffect(() => {
    load();
  }, [load]);

  async function invite() {
    setBusy(true);
    setError(null);
    setClaimLink(null);
    try {
      const res = await api<{ token: string }>('POST', `/orgs/${orgId}/invitations`, { email, role });
      setClaimLink(`${window.location.origin}/invite?token=${encodeURIComponent(res.token)}`);
      setEmail('');
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    setError(null);
    try {
      await api('DELETE', `/orgs/${orgId}/invitations/${id}`);
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <div className="card">
      <h3 style={{ marginTop: 0 }}>Team</h3>
      {error && <p className="error">{error}</p>}

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <div style={{ flex: 2, minWidth: 200 }}>
          <label htmlFor="invite-email">Invite by email</label>
          <input id="invite-email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="teammate@example.com" />
        </div>
        <div style={{ flex: 1, minWidth: 160 }}>
          <label htmlFor="invite-role">Role</label>
          <select id="invite-role" value={role} onChange={(e) => setRole(e.target.value)}>
            {ROLE_OPTIONS.map((r) => (
              <option key={r.key} value={r.key}>
                {r.label}
              </option>
            ))}
          </select>
        </div>
        <button className="btn" disabled={busy || !email} onClick={invite}>
          {busy ? 'Inviting…' : 'Send invite'}
        </button>
      </div>

      {claimLink && (
        <p className="success" style={{ marginTop: 12, wordBreak: 'break-all' }}>
          Invite sent. Claim link (also emailed): <code>{claimLink}</code>
        </p>
      )}

      <div style={{ marginTop: 16 }}>
        {!invites ? (
          <p className="muted">Loading…</p>
        ) : invites.length === 0 ? (
          <p className="muted">No invitations yet.</p>
        ) : (
          invites.map((inv) => (
            <div key={inv.id} className="price-row" style={{ alignItems: 'center' }}>
              <span style={{ flex: 1 }}>
                {inv.email} · <span className="muted">{inv.roleKey}</span>
              </span>
              <span className="badge">{inv.status.toLowerCase()}</span>
              {inv.status === 'PENDING' && (
                <button className="btn secondary" style={{ marginLeft: 8 }} onClick={() => revoke(inv.id)}>
                  Revoke
                </button>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
