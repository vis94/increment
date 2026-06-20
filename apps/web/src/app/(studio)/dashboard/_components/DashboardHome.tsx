'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, Plus } from 'lucide-react';
import { useApi } from '@/lib/useApi';
import type { Me, Org } from '@/lib/types';
import { Panel, PageError, StudioButton } from './studio-ui';
import { StudioAccountMenu } from './StudioAccountMenu';

// Studio entry. We never land the organizer on a "pick a group" list — if they belong to any org we
// go straight into their default (first) group's dashboard; switching/creating groups lives in the
// sidebar switcher. The create-org screen shows only when they have zero orgs, or when they
// explicitly chose "New organization" (?new=1).
export function DashboardHome() {
  const api = useApi();
  const router = useRouter();
  const forceNew = useSearchParams().get('new') === '1';

  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api<Me>('GET', '/me')
      .then((m) => {
        // Any org + not explicitly creating → straight into the default (first) group.
        if (!forceNew && m.organizations.length >= 1) {
          router.replace(`/dashboard/${m.organizations[0].id}`);
          return; // leave `me` null so we show the "opening…" state, not the create form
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

  const Header = () => (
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
  );

  // While we resolve /me (and redirect organizers with an existing group), don't flash the form.
  if (!me) {
    return (
      <div className="mx-auto max-w-[640px] px-6 py-16">
        <Header />
        <PageError>{error}</PageError>
        {!error && <p className="text-sm text-muted-foreground">Opening your dashboard…</p>}
      </div>
    );
  }

  const hasOrgs = me.organizations.length > 0;

  return (
    <div className="mx-auto max-w-[640px] px-6 py-16">
      <Header />
      <PageError>{error}</PageError>

      {forceNew && hasOrgs && (
        <Link
          href={`/dashboard/${me.organizations[0].id}`}
          className="mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-text-dim hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" /> Back to dashboard
        </Link>
      )}

      <Panel>
        <h2 className="mb-1 text-lg font-bold">
          {hasOrgs ? 'Create another organization' : 'Create your organization'}
        </h2>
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
