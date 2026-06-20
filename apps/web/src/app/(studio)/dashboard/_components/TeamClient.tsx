'use client';

import { useCallback, useEffect, useState } from 'react';
import { useApi } from '@/lib/useApi';
import type { OrgInvitation } from '@/lib/types';
import type { OrgMember } from './api-types';
import {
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
  StudioButton,
} from './studio-ui';

const ROLE_OPTIONS = [
  { key: 'org.manager', label: 'Manager — run events, refunds' },
  { key: 'org.staff', label: 'Staff — view + door scan' },
  { key: 'org.scanner', label: 'Door scanner — scan only' },
];

const ROLE_LABEL: Record<string, string> = {
  'org.owner': 'Owner',
  'org.manager': 'Manager',
  'org.staff': 'Staff',
  'org.scanner': 'Door scanner',
};

// Organizer team management (Phase 6) — accepted members + pending invitations, invite, revoke.
// Requires org:manage_members (the API enforces it). Claim link is shown once on invite.
export function TeamClient({ orgId }: { orgId: string }) {
  const api = useApi();
  const [members, setMembers] = useState<OrgMember[] | null>(null);
  const [invites, setInvites] = useState<OrgInvitation[] | null>(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState(ROLE_OPTIONS[0].key);
  const [error, setError] = useState<string | null>(null);
  const [claimLink, setClaimLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api<OrgMember[]>('GET', `/orgs/${orgId}/members`).then(setMembers).catch((e) => setError((e as Error).message));
    api<OrgInvitation[]>('GET', `/orgs/${orgId}/invitations`).then(setInvites).catch(() => {});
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

  const pending = (invites ?? []).filter((i) => i.status === 'PENDING');

  return (
    <div className="flex flex-col gap-4">
      <PageError>{error}</PageError>

      <Panel>
        <PanelHeader title="Invite a teammate" />
        <div className="grid items-end gap-3 sm:grid-cols-[2fr_1.4fr_auto]">
          <Field label="Email" htmlFor="inv-email">
            <Input
              id="inv-email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="teammate@example.com"
            />
          </Field>
          <Field label="Role" htmlFor="inv-role">
            <Select id="inv-role" value={role} onChange={(e) => setRole(e.target.value)}>
              {ROLE_OPTIONS.map((r) => (
                <option key={r.key} value={r.key}>
                  {r.label}
                </option>
              ))}
            </Select>
          </Field>
          <div className="mb-3">
            <StudioButton disabled={busy || !email} onClick={invite}>
              {busy ? 'Inviting…' : 'Send invite'}
            </StudioButton>
          </div>
        </div>
        {claimLink && (
          <PageNotice>
            Invite sent (also emailed). Claim link: <code className="break-all">{claimLink}</code>
          </PageNotice>
        )}
      </Panel>

      <Panel>
        <PanelHeader title="Members" />
        {!members ? (
          <Loading />
        ) : members.length === 0 ? (
          <Empty>No members yet.</Empty>
        ) : (
          <div>
            {members.map((m) => (
              <div key={m.userId} className="flex items-center gap-3 border-t border-border py-3 first:border-t-0">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold">{m.name || m.email}</div>
                  {m.name && <div className="truncate text-[12px] text-text-dim">{m.email}</div>}
                </div>
                <Pill tone={m.roleKey === 'org.owner' ? 'live' : 'neutral'}>
                  {ROLE_LABEL[m.roleKey] ?? m.roleKey}
                </Pill>
              </div>
            ))}
          </div>
        )}
      </Panel>

      {pending.length > 0 && (
        <Panel>
          <PanelHeader title="Pending invitations" />
          {pending.map((inv) => (
            <div key={inv.id} className="flex items-center gap-3 border-t border-border py-3 first:border-t-0">
              <span className="min-w-0 flex-1 truncate text-sm">
                {inv.email} · <span className="text-text-dim">{ROLE_LABEL[inv.roleKey] ?? inv.roleKey}</span>
              </span>
              <Pill tone="draft">pending</Pill>
              <StudioButton variant="ghost" onClick={() => revoke(inv.id)}>
                Revoke
              </StudioButton>
            </div>
          ))}
        </Panel>
      )}
    </div>
  );
}
