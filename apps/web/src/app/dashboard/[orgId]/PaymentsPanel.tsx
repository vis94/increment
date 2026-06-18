'use client';

import { useCallback, useEffect, useState } from 'react';
import { useApi } from '@/lib/useApi';
import { formatCents } from '@/lib/money';

// Connect status shape returned by GET /orgs/:orgId/connect/status (ConnectStatusView).
interface ConnectStatus {
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
  detailsSubmitted: boolean;
  needsOnboarding: boolean;
}

interface Payout {
  id: string;
  amountCents: number;
  currency: string;
  status: string;
  arrivalDate: string | null;
}

// Organizer "Payments & payouts" onboarding panel (Phase 5). An org must complete Stripe Connect
// KYC (charges_enabled) before it can publish/sell — this is where they kick that off and see
// status. Mirrors the dashboard's client-fetch pattern (useApi + load on mount).
export function PaymentsPanel({ orgId }: { orgId: string }) {
  const api = useApi();
  const [status, setStatus] = useState<ConnectStatus | null>(null);
  const [payouts, setPayouts] = useState<Payout[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // GET /connect/status refreshes from Stripe server-side, so landing here after onboarding
  // (Stripe's return_url) reflects the latest capability state. Payouts are best-effort.
  const load = useCallback(() => {
    setError(null);
    api<ConnectStatus>('GET', `/orgs/${orgId}/connect/status`)
      .then(setStatus)
      .catch((e) => setError((e as Error).message));
    api<Payout[]>('GET', `/orgs/${orgId}/payouts`)
      .then(setPayouts)
      .catch(() => {}); // non-critical; absent until Stripe sends payout webhooks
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
        returnUrl: `${origin}/dashboard/${orgId}?connect=return`,
        refreshUrl: `${origin}/dashboard/${orgId}?connect=refresh`,
      });
      window.location.href = url; // hand off to Stripe-hosted KYC
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h3 style={{ marginTop: 0, marginBottom: 0 }}>Payments &amp; payouts</h3>
        {status && (
          <span className={`badge ${status.chargesEnabled ? 'live' : ''}`}>
            {status.chargesEnabled ? 'Enabled' : status.detailsSubmitted ? 'Pending' : 'Not set up'}
          </span>
        )}
      </div>

      {error && <p className="error">{error}</p>}
      {!status && !error && <p className="muted">Checking payout status…</p>}

      {status?.chargesEnabled && (
        <p className="success" style={{ marginBottom: 0 }}>
          Payouts enabled — you can publish events and get paid.
        </p>
      )}

      {status && !status.chargesEnabled && status.detailsSubmitted && (
        <>
          <p className="muted">
            Your details are submitted and Stripe is reviewing them. You can publish events once
            you’re verified — if Stripe is still asking for information, continue setup to finish it.
          </p>
          <div className="row" style={{ alignItems: 'center' }}>
            {/* Resume Stripe onboarding — covers the case where verification is incomplete
                (e.g. an identity document is still required) so the organizer is never stranded. */}
            <button className="btn" disabled={busy} onClick={setUpPayouts}>
              {busy ? 'Redirecting…' : 'Continue setup'}
            </button>
            <button className="btn secondary" disabled={busy} onClick={load}>
              Refresh status
            </button>
          </div>
        </>
      )}

      {status && status.needsOnboarding && !status.detailsSubmitted && (
        <>
          <p className="muted">
            Connect a Stripe account to collect payments and receive payouts. You can’t publish or
            sell events until this is done.
          </p>
          <button className="btn" disabled={busy} onClick={setUpPayouts}>
            {busy ? 'Redirecting…' : 'Set up payouts'}
          </button>
        </>
      )}

      {payouts.length > 0 && (
        <div style={{ marginTop: '1rem' }}>
          <div className="muted" style={{ fontSize: '0.8rem', marginBottom: '0.25rem' }}>Recent payouts</div>
          {payouts.slice(0, 5).map((p) => (
            <div key={p.id} className="row" style={{ alignItems: 'center', padding: '0.25rem 0' }}>
              <strong style={{ flex: 1 }}>{formatCents(p.amountCents)}</strong>
              <span className={`badge ${p.status === 'PAID' ? 'live' : ''}`} style={{ flex: 1 }}>{p.status}</span>
              <span className="muted" style={{ flex: 1, textAlign: 'right' }}>
                {p.arrivalDate ? new Date(p.arrivalDate).toLocaleDateString() : '—'}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
