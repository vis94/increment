'use client';

import { useState } from 'react';

// Post-purchase marketing opt-in (the nudge, §12 2026-06-17). This is the buyer-side consent path
// — deliberately AFTER the sale, never a checkout field. Records consent for the order's buyer +
// organizer via POST /api/orders/:id/consent (HR-9). Opt-in only; no PII collected here.
const PROOF_TEXT = 'Email me about future events from this organizer (post-purchase opt-in).';

export function MarketingNudge({ orderId }: { orderId: string }) {
  const [status, setStatus] = useState<'idle' | 'busy' | 'done' | 'error'>('idle');

  async function optIn() {
    setStatus('busy');
    try {
      const res = await fetch(`/api/orders/${orderId}/consent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: true, proofText: PROOF_TEXT }),
      });
      if (!res.ok) throw new Error(`failed (${res.status})`);
      setStatus('done');
    } catch {
      setStatus('error');
    }
  }

  if (status === 'done') {
    return (
      <p className="muted" style={{ marginTop: '1.5rem' }}>
        You&apos;re on the list — we&apos;ll email you about future events. 🎉
      </p>
    );
  }

  return (
    <div
      style={{
        marginTop: '1.5rem',
        paddingTop: '1.5rem',
        borderTop: '1px solid var(--border, rgba(0,0,0,0.1))',
      }}
    >
      <p style={{ margin: '0 0 0.75rem' }}>Want to hear about future events from this organizer?</p>
      <button className="btn secondary" disabled={status === 'busy'} onClick={optIn}>
        {status === 'busy' ? 'Saving…' : 'Email me about future events'}
      </button>
      {status === 'error' && <p className="error">Couldn&apos;t save that — please try again.</p>}
    </div>
  );
}
