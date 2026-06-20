'use client';

import { useCallback, useEffect, useState } from 'react';
import { useApi } from '@/lib/useApi';
import { formatCents } from '@/lib/money';
import type { ConnectStatus, Payout } from './api-types';
import { Empty, Loading, PageError, Panel, PanelHeader, Pill, StudioButton } from './studio-ui';

// Stripe Connect status + onboarding + payout history (Phase 5). An org must complete KYC
// (charges_enabled) before it can publish/sell.
export function PayoutsClient({ orgId }: { orgId: string }) {
  const api = useApi();
  const [status, setStatus] = useState<ConnectStatus | null>(null);
  const [payouts, setPayouts] = useState<Payout[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    setError(null);
    api<ConnectStatus>('GET', `/orgs/${orgId}/connect/status`).then(setStatus).catch((e) => setError((e as Error).message));
    api<Payout[]>('GET', `/orgs/${orgId}/payouts`).then(setPayouts).catch(() => {});
  }, [api, orgId]);
  useEffect(() => {
    load();
  }, [load]);

  async function setUpPayouts() {
    setBusy(true);
    setError(null);
    try {
      const origin = window.location.origin;
      const { url } = await api<{ url: string }>('POST', `/orgs/${orgId}/connect/onboarding-link`, {
        returnUrl: `${origin}/dashboard/${orgId}/payouts?connect=return`,
        refreshUrl: `${origin}/dashboard/${orgId}/payouts?connect=refresh`,
      });
      window.location.href = url;
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <PageError>{error}</PageError>

      <Panel>
        <PanelHeader
          title="Stripe Connect"
          action={
            status && (
              <Pill tone={status.chargesEnabled ? 'live' : status.detailsSubmitted ? 'neutral' : 'draft'}>
                {status.chargesEnabled ? 'Enabled' : status.detailsSubmitted ? 'Pending review' : 'Not set up'}
              </Pill>
            )
          }
        />
        {!status ? (
          <Loading label="Checking payout status…" />
        ) : status.chargesEnabled ? (
          <p className="text-sm text-primary">Payouts enabled — you can publish events and get paid.</p>
        ) : status.detailsSubmitted ? (
          <>
            <p className="mb-3 text-sm text-muted-foreground">
              Your details are submitted and Stripe is reviewing them. If Stripe still needs
              information, continue setup to finish it.
            </p>
            <div className="flex gap-2.5">
              <StudioButton disabled={busy} onClick={setUpPayouts}>
                {busy ? 'Redirecting…' : 'Continue setup'}
              </StudioButton>
              <StudioButton variant="ghost" disabled={busy} onClick={load}>
                Refresh status
              </StudioButton>
            </div>
          </>
        ) : (
          <>
            <p className="mb-3 text-sm text-muted-foreground">
              Connect a Stripe account to collect payments and receive payouts. You can’t publish or
              sell events until this is done.
            </p>
            <StudioButton disabled={busy} onClick={setUpPayouts}>
              {busy ? 'Redirecting…' : 'Set up payouts'}
            </StudioButton>
          </>
        )}
      </Panel>

      <Panel>
        <PanelHeader title="Payout history" />
        {payouts.length === 0 ? (
          <Empty>No payouts yet. They appear here once Stripe sends funds to your bank.</Empty>
        ) : (
          <table className="w-full border-collapse">
            <thead>
              <tr className="text-left">
                {['Amount', 'Status', 'Arrival'].map((h, i) => (
                  <th
                    key={h}
                    className={`pb-3 font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-text-dim ${
                      i > 0 ? 'text-right' : ''
                    }`}
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {payouts.map((p) => (
                <tr key={p.id} className="border-t border-border">
                  <td className="py-3 font-mono text-[14px] font-semibold">{formatCents(p.amountCents)}</td>
                  <td className="py-3 text-right">
                    <Pill tone={p.status === 'PAID' ? 'live' : 'neutral'}>{p.status.toLowerCase()}</Pill>
                  </td>
                  <td className="py-3 text-right font-mono text-[12px] text-text-dim">
                    {p.arrivalDate ? new Date(p.arrivalDate).toLocaleDateString() : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
    </div>
  );
}
