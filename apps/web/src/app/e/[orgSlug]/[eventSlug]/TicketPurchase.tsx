'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { loadStripe } from '@stripe/stripe-js';
import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { formatCents } from '@/lib/money';
import type { EventPage } from '@/lib/types';

// Checkout state machine (§7 from the buyer's seat):
//   select  → POST /api/holds (10-min hold)  → POST /api/orders (priced server-side, INV-5)
//   pay     → Stripe PaymentElement confirm (card data never touches our servers)
//   →       Stripe webhook finalizes the order (HR-5); /checkout/complete shows the outcome.
// When the API runs the FakeSettlementProvider (no Stripe configured), the clientSecret is
// fake — we show a clearly-marked dev-only "simulate payment" path instead of PaymentElement.

const STRIPE_PK = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
const stripePromise = STRIPE_PK ? loadStripe(STRIPE_PK) : null;

interface OrderResult {
  orderId: string;
  clientSecret: string;
  amountCents: number;
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg =
      (typeof data?.message === 'string' && data.message) ||
      (typeof data?.message?.message === 'string' && data.message.message) ||
      data?.code ||
      `Request failed (${res.status})`;
    throw new Error(msg);
  }
  return data as T;
}

export function TicketPurchase({ event }: { event: EventPage }) {
  const router = useRouter();
  const [qty, setQty] = useState<Record<string, number>>({});
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [state, setState] = useState('');
  const [postalCode, setPostalCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [order, setOrder] = useState<OrderResult | null>(null);

  const lines = useMemo(
    () =>
      event.ticketTypes
        .filter((t) => (qty[t.id] ?? 0) > 0)
        .map((t) => ({ ticketTypeId: t.id, qty: qty[t.id] })),
    [event.ticketTypes, qty],
  );
  const displaySubtotal = event.ticketTypes.reduce(
    (s, t) => s + (qty[t.id] ?? 0) * t.priceCents,
    0,
  );

  async function startCheckout() {
    setBusy(true);
    setError(null);
    try {
      const hold = await postJson<{ holdGroupId: string }>('/api/holds', {
        eventId: event.id,
        lines,
      });
      const address =
        state || postalCode ? { country: 'US', state: state || undefined, postalCode: postalCode || undefined } : undefined;
      const res = await postJson<OrderResult>('/api/orders', {
        holdGroupId: hold.holdGroupId,
        email,
        code: code || undefined,
        address,
      });
      setOrder(res);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (order) {
    const isFake = order.clientSecret.includes('_secret_fake');
    return (
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Payment</h3>
        <div className="price-row total">
          <span>Total</span>
          <span>{formatCents(order.amountCents, event.currency)}</span>
        </div>
        <p className="muted">
          Final total includes any discount, sales tax, and service fee — computed by the server.
        </p>
        {isFake ? (
          <DevFakePayment order={order} onDone={() => router.push('/checkout/complete?dev=1')} />
        ) : stripePromise ? (
          <Elements stripe={stripePromise} options={{ clientSecret: order.clientSecret }}>
            <StripePayForm />
          </Elements>
        ) : (
          <p className="error">
            Stripe publishable key is not configured (NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY) — cannot
            render the payment form for a real PaymentIntent.
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="card">
      {event.ticketTypes.map((t) => (
        <div key={t.id} className="price-row" style={{ alignItems: 'center' }}>
          <span>
            {t.name} — {formatCents(t.priceCents, t.currency)}{' '}
            {t.soldOut ? (
              <span className="badge">Sold out</span>
            ) : (
              t.available <= 10 && <span className="badge live">{t.available} left</span>
            )}
          </span>
          <span style={{ flex: '0 0 90px' }}>
            <select
              aria-label={`Quantity for ${t.name}`}
              disabled={t.soldOut}
              value={qty[t.id] ?? 0}
              onChange={(e) => setQty((q) => ({ ...q, [t.id]: Number(e.target.value) }))}
            >
              {Array.from(
                { length: Math.min(t.maxPerOrder ?? 8, t.available, 8) + 1 },
                (_, i) => i,
              ).map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </span>
        </div>
      ))}

      <label htmlFor="email">Email (tickets are sent here)</label>
      <input
        id="email"
        type="email"
        required
        placeholder="you@example.com"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
      />

      <div className="row">
        <div>
          <label htmlFor="promo">Promo code (optional)</label>
          <input id="promo" value={code} onChange={(e) => setCode(e.target.value)} />
        </div>
        <div>
          <label htmlFor="state">State</label>
          <input
            id="state"
            placeholder="CA"
            maxLength={2}
            value={state}
            onChange={(e) => setState(e.target.value.toUpperCase())}
          />
        </div>
        <div>
          <label htmlFor="zip">ZIP (for sales tax)</label>
          <input id="zip" value={postalCode} onChange={(e) => setPostalCode(e.target.value)} />
        </div>
      </div>

      {displaySubtotal > 0 && (
        <div className="price-row" style={{ marginTop: '0.75rem' }}>
          <span className="muted">Tickets</span>
          <span>{formatCents(displaySubtotal, event.currency)}</span>
        </div>
      )}

      <div style={{ marginTop: '1rem' }}>
        <button
          className="btn"
          disabled={busy || lines.length === 0 || !email}
          onClick={startCheckout}
        >
          {busy ? 'Reserving…' : 'Continue to payment'}
        </button>
        <span className="muted" style={{ marginLeft: '0.75rem' }}>
          Tickets are held for 10 minutes while you pay.
        </span>
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

function StripePayForm() {
  const stripe = useStripe();
  const elements = useElements();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function pay() {
    if (!stripe || !elements) return;
    setBusy(true);
    setError(null);
    const { error: err } = await stripe.confirmPayment({
      elements,
      confirmParams: { return_url: `${window.location.origin}/checkout/complete` },
    });
    // On success Stripe redirects to return_url; reaching here means a validation/card error.
    if (err) setError(err.message ?? 'Payment failed');
    setBusy(false);
  }

  return (
    <>
      <PaymentElement />
      <div style={{ marginTop: '1rem' }}>
        <button className="btn" disabled={busy || !stripe} onClick={pay}>
          {busy ? 'Processing…' : 'Pay now'}
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </>
  );
}

// Dev-only path: visible ONLY when the API issued a FakeSettlementProvider clientSecret
// (i.e. Stripe is not configured). Drives the same webhook finalization path as production
// (HR-5) by posting the fake provider's trusted-JSON webhook.
function DevFakePayment({ order, onDone }: { order: OrderResult; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function simulate() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/webhooks/stripe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: `evt_dev_${order.orderId}`,
          type: 'payment_intent.succeeded',
          data: { object: { id: `pi_fake_${order.orderId}`, amount: order.amountCents } },
        }),
      });
      if (!res.ok) throw new Error(`webhook simulation failed (${res.status})`);
      onDone();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <>
      <p className="error">
        Dev mode: the API is running the Fake settlement provider (no Stripe keys), so there is no
        real payment form.
      </p>
      <button className="btn" disabled={busy} onClick={simulate}>
        {busy ? 'Simulating…' : 'Simulate successful payment (dev only)'}
      </button>
      {error && <p className="error">{error}</p>}
    </>
  );
}
