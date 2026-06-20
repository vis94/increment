'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { useApi } from '@/lib/useApi';
import type { Me } from '@/lib/types';
import type { ConnectStatus } from './api-types';
import { Field, Input, Loading, Panel, PanelHeader, Pill } from './studio-ui';

// Org settings (v1: identity is read-only — name/slug are set at creation; editable profile +
// branding land with the org settings GET/PATCH endpoint). Connect + Team are deep-linked.
export function SettingsClient({ orgId }: { orgId: string }) {
  const api = useApi();
  const [me, setMe] = useState<Me | null>(null);
  const [connect, setConnect] = useState<ConnectStatus | null>(null);

  useEffect(() => {
    api<Me>('GET', '/me').then(setMe).catch(() => {});
    api<ConnectStatus>('GET', `/orgs/${orgId}/connect/status`).then(setConnect).catch(() => {});
  }, [api, orgId]);

  const org = me?.organizations.find((o) => o.id === orgId) ?? null;

  return (
    <div className="flex max-w-[640px] flex-col gap-4">
      <Panel>
        <PanelHeader title="Organization" />
        {!org ? (
          <Loading />
        ) : (
          <>
            <Field label="Name">
              <Input value={org.name} readOnly disabled />
            </Field>
            <Field label="Slug" hint="Used in your public event URLs.">
              <Input value={`/${org.slug}`} readOnly disabled className="font-mono" />
            </Field>
            <Field label="Organization ID" hint="Share this with support if you need help.">
              <Input value={org.id} readOnly disabled className="font-mono text-[12px]" />
            </Field>
            <p className="text-[12px] text-text-dim">
              Editable profile, branding, and timezone settings arrive in a later update.
            </p>
          </>
        )}
      </Panel>

      <Link
        href={`/dashboard/${orgId}/payouts`}
        className="flex items-center justify-between rounded-2xl border border-border bg-card p-5 hover:border-text-dim"
      >
        <div>
          <div className="font-semibold">Payments &amp; payouts</div>
          <div className="text-[13px] text-text-dim">Stripe Connect, KYC, and payout history</div>
        </div>
        <div className="flex items-center gap-3">
          {connect && (
            <Pill tone={connect.chargesEnabled ? 'live' : 'draft'}>
              {connect.chargesEnabled ? 'Enabled' : 'Action needed'}
            </Pill>
          )}
          <ArrowRight className="h-5 w-5 text-text-dim" />
        </div>
      </Link>

      <Link
        href={`/dashboard/${orgId}/team`}
        className="flex items-center justify-between rounded-2xl border border-border bg-card p-5 hover:border-text-dim"
      >
        <div>
          <div className="font-semibold">Team &amp; roles</div>
          <div className="text-[13px] text-text-dim">Invite teammates and manage access</div>
        </div>
        <ArrowRight className="h-5 w-5 text-text-dim" />
      </Link>
    </div>
  );
}
