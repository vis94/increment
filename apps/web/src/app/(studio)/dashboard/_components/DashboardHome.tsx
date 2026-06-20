'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowRight, Plus } from 'lucide-react';
import { useApi } from '@/lib/useApi';
import type { Me, Org } from '@/lib/types';
import { Panel, PageError, StudioButton } from './studio-ui';
import { StudioAccountMenu } from './StudioAccountMenu';

// Org bootstrap (no org selected yet). Auto-routes a single-org organizer straight into their
// dashboard; otherwise lists orgs to pick + a create form. ?new=1 forces the create view.
export function DashboardHome() {
  const api = useApi();
  const router = useRouter();
  const params = useSearchParams();
  const forceNew = params.get('new') === '1';

  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api<Me>('GET', '/me')
      .then((m) => {
        // Single org + not explicitly creating → jump straight in.
        if (!forceNew && m.organizations.length === 1) {
          router.replace(`/dashboard/${m.organizations[0].id}`);
          return;
        }
        setMe(m);
      })
      .catch((e) => setError((e as Error).message));
  }, [api, router, forceNew]);

  useEffect(() => {
    load();
  }, [load]);

  async function createOrg() {
    setBusy(true);
    setError(null);
    try {
      const org = await api<Org>('POST', '/orgs', { name, slug });
      router.replace(`/dashboard/${org.id}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-[640px] px-6 py-16">
      <div className="mb-8 flex items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5">
          <span className="flex items-end gap-[3px]" aria-hidden>
            <span className="w-[5px] rounded-[1px] bg-[oklch(0.7_0.01_260)]" style={{ height: 10 }} />
            <span className="w-[5px] rounded-[1px] bg-[oklch(0.7_0.01_260)]" style={{ height: 16 }} />
            <span className="w-[5px] rounded-[1px] bg-primary" style={{ height: 22 }} />
          </span>
          <span className="text-xl font-extrabold tracking-[-0.02em]">Increment</span>
          <span className="rounded-[5px] border border-primary/40 px-1.5 py-0.5 font-mono text-[9px] font-medium uppercase tracking-[0.1em] text-primary">
            Studio
          </span>
        </div>
        <StudioAccountMenu variant="bar" />
      </div>

      <PageError>{error}</PageError>

      {me && me.organizations.length > 0 && (
        <div className="mb-8">
          <h2 className="mb-3 text-lg font-bold">Your organizations</h2>
          <div className="flex flex-col gap-2.5">
            {me.organizations.map((o) => (
              <Link
                key={o.id}
                href={`/dashboard/${o.id}`}
                className="group flex items-center justify-between rounded-2xl border border-border bg-card px-5 py-4 transition-colors hover:border-text-dim"
              >
                <span>
                  <span className="block font-semibold">{o.name}</span>
                  <span className="block text-[13px] text-text-dim">/{o.slug}</span>
                </span>
                <ArrowRight className="h-5 w-5 text-text-dim transition-colors group-hover:text-foreground" />
              </Link>
            ))}
          </div>
        </div>
      )}

      <Panel>
        <h2 className="mb-1 text-lg font-bold">Create an organization</h2>
        <p className="mb-4 text-sm text-muted-foreground">
          Your organization is your brand — it owns your events, sales, and payouts.
        </p>
        <label className="mb-1 block text-[13px] font-medium" htmlFor="org-name">
          Name
        </label>
        <input
          id="org-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="The Lantern Room"
          className="mb-3 w-full rounded-[10px] border border-input bg-background px-3.5 py-2.5 text-sm outline-none focus:border-primary"
        />
        <label className="mb-1 block text-[13px] font-medium" htmlFor="org-slug">
          Slug (used in your event URLs)
        </label>
        <input
          id="org-slug"
          value={slug}
          onChange={(e) => setSlug(e.target.value.toLowerCase())}
          placeholder="lantern-room"
          className="mb-4 w-full rounded-[10px] border border-input bg-background px-3.5 py-2.5 font-mono text-sm outline-none focus:border-primary"
        />
        <StudioButton disabled={busy || !name || !slug} onClick={createOrg}>
          <Plus className="h-4 w-4" /> {busy ? 'Creating…' : 'Create organization'}
        </StudioButton>
      </Panel>
    </div>
  );
}
