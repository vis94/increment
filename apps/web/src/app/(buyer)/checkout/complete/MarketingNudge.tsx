'use client';

import { useState } from 'react';
import { Check } from 'lucide-react';

// Post-purchase marketing opt-in (the nudge, §12 2026-06-17). The buyer-side consent path —
// deliberately AFTER the sale, never a checkout field. Records consent for the order's buyer +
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
      <div className="mt-6 flex items-center justify-center gap-2 border-t border-border pt-6 text-sm text-muted-foreground">
        <Check className="size-4 text-success" /> You’re on the list — we’ll email you about future events.
      </div>
    );
  }

  return (
    <div className="mt-6 border-t border-border pt-6">
      <p className="text-sm text-muted-foreground">Want to hear about future events from this organizer?</p>
      <button
        disabled={status === 'busy'}
        onClick={optIn}
        className="mt-3 inline-flex items-center justify-center rounded-full border border-border px-5 py-2.5 text-sm font-semibold transition-colors hover:bg-secondary disabled:opacity-50"
      >
        {status === 'busy' ? 'Saving…' : 'Email me about future events'}
      </button>
      {status === 'error' && (
        <p className="mt-2 text-sm text-destructive">Couldn’t save that — please try again.</p>
      )}
    </div>
  );
}
