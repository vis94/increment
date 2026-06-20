'use client';

import { useCallback, useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import { useApi } from '@/lib/useApi';
import type { AdminOrg, AuditEntry, Me } from '@/lib/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

// Platform-admin console (Phase 6, ADR-012): org lookup, suspend/unsuspend, fee override, and the
// append-only audit log. Acts through the /admin API (which audit-logs every privileged write).
// Now on the design system (dark .theme-studio).
export function AdminConsole() {
  const api = useApi();
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<Me>('GET', '/me').then(setMe).catch((e) => setError((e as Error).message));
  }, [api]);

  if (error)
    return <p className="rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">{error}</p>;
  if (!me) return <p className="py-10 text-center text-sm text-muted-foreground">Loading…</p>;
  if (!me.isPlatformAdmin)
    return (
      <div className="rounded-2xl border border-border bg-card p-6">
        <h1 className="text-lg font-bold">Platform admin</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          You don’t have access to the platform-admin console.
        </p>
      </div>
    );

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-extrabold tracking-[-0.02em]">Platform admin</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Organization oversight and the append-only audit log.
        </p>
      </div>
      <OrgAdmin />
      <AuditLog />
    </div>
  );
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border border-border bg-card p-5">
      <h2 className="mb-4 text-base font-bold">{title}</h2>
      {children}
    </div>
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
    <Panel title="Organizations">
      {error && <p className="mb-3 text-sm text-destructive">{error}</p>}
      <div className="flex gap-2">
        <div className="flex flex-1 items-center gap-2 rounded-[10px] border border-input bg-background px-3 py-2.5">
          <Search className="size-4 text-text-dim" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && load(query)}
            placeholder="Search by name or slug"
            className="w-full bg-transparent text-sm outline-none placeholder:text-text-dim"
          />
        </div>
        <Button variant="secondary" onClick={() => load(query)}>
          Search
        </Button>
      </div>

      <div className="mt-4 flex flex-col gap-3">
        {!orgs ? (
          <p className="py-6 text-center text-sm text-muted-foreground">Loading…</p>
        ) : orgs.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">No organizations found.</p>
        ) : (
          orgs.map((o) => <OrgCard key={o.id} org={o} onChanged={() => load(query)} />)
        )}
      </div>
    </Panel>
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
    <div className="rounded-xl border border-border bg-background p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <span className="font-semibold">{org.name}</span>{' '}
          <span className="font-mono text-[13px] text-text-dim">/{org.slug}</span>
        </div>
        {suspended ? (
          <Badge variant="danger">Suspended</Badge>
        ) : org.chargesEnabled ? (
          <Badge variant="success">Selling</Badge>
        ) : (
          <Badge variant="warning">Not onboarded</Badge>
        )}
      </div>
      {error && <p className="mt-2 text-sm text-destructive">{error}</p>}

      <div className="mt-3 flex flex-wrap items-end gap-2.5">
        <div className="grid gap-1.5">
          <Label htmlFor={`bps-${org.id}`} className="text-text-dim">Fee bps</Label>
          <Input
            id={`bps-${org.id}`}
            className="w-24"
            value={feeBps}
            onChange={(e) => setFeeBps(e.target.value)}
            placeholder="default"
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`flat-${org.id}`} className="text-text-dim">Fee flat (¢)</Label>
          <Input
            id={`flat-${org.id}`}
            className="w-24"
            value={feeFlat}
            onChange={(e) => setFeeFlat(e.target.value)}
            placeholder="default"
          />
        </div>
        <Button
          variant="secondary"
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
        </Button>
        {suspended ? (
          <Button disabled={busy} onClick={() => run(() => api('POST', `/admin/orgs/${org.id}/unsuspend`))}>
            Unsuspend
          </Button>
        ) : (
          <Button
            variant="danger"
            disabled={busy}
            onClick={() =>
              run(() =>
                api('POST', `/admin/orgs/${org.id}/suspend`, {
                  reason: window.prompt('Reason for suspension?') ?? '',
                }),
              )
            }
          >
            Suspend
          </Button>
        )}
      </div>
      {suspended && org.suspendedReason && (
        <p className="mt-2 text-sm text-muted-foreground">Reason: {org.suspendedReason}</p>
      )}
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
    <Panel title="Audit log">
      {error && <p className="mb-3 text-sm text-destructive">{error}</p>}
      {!rows ? (
        <p className="py-6 text-center text-sm text-muted-foreground">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">No audit entries.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr>
                {['When', 'Action', 'Actor', 'Target'].map((h) => (
                  <th
                    key={h}
                    className="pb-3 text-left font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-text-dim"
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t border-border">
                  <td className="py-2.5 pr-4 text-muted-foreground">
                    {r.createdAt ? new Date(r.createdAt).toLocaleString() : '—'}
                  </td>
                  <td className="py-2.5 pr-4">
                    <code className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[12px]">{r.action}</code>
                  </td>
                  <td className="py-2.5 pr-4 font-mono text-[12px] text-muted-foreground">
                    {r.actorType ?? '—'}
                    {r.actorUserId ? ` ${r.actorUserId.slice(0, 8)}` : ''}
                  </td>
                  <td className="py-2.5 font-mono text-[12px] text-muted-foreground">
                    {r.targetType ?? '—'}
                    {r.targetId ? ` ${r.targetId.slice(0, 8)}` : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
