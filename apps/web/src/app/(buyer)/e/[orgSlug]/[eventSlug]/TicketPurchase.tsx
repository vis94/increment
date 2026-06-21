'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth, useUser } from '@clerk/nextjs';
import { Minus, Plus } from 'lucide-react';
import { loadStripe } from '@stripe/stripe-js';
import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { formatCents } from '@/lib/money';
import { US_STATES } from '@/lib/locations';
import { getSessionId, trackFunnel } from '@/lib/funnel';
import type { EventPage } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Money } from '@/components/Money';

type GetToken = () => Promise<string | null>;

// Checkout state machine (§7 from the buyer's seat) — logic identical to the original; only the
// presentation is themed to the buyer design system:
//   select  → POST /api/holds (10-min hold)  → POST /api/orders (priced server-side, INV-5)
//   pay     → Stripe PaymentElement confirm (card data never touches our servers)
//   →       Stripe webhook finalizes the order (HR-5); /checkout/complete shows the outcome.

const STRIPE_PK = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
const stripePromise = STRIPE_PK ? loadStripe(STRIPE_PK) : null;

interface OrderResult {
  orderId: string;
  clientSecret: string;
  amountCents: number;
}

async function postJson<T>(path: string, body: unknown, token?: string | null): Promise<T> {
  const res = await fetch(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': crypto.randomUUID(),
      // When the buyer is signed in we forward their Clerk session so the API resolves the
      // authenticated principal (links the order to their account; no email needed). Guests omit it.
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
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

// Entry point. Branches so Clerk hooks are only ever called when ClerkProvider is mounted
// (the buyer layout mounts it only when Clerk is configured — otherwise guest-only).
export function TicketPurchase({ event, clerkEnabled }: { event: EventPage; clerkEnabled: boolean }) {
  if (clerkEnabled) return <AuthedPurchase event={event} />;
  return <PurchaseUI event={event} signedInEmail={null} getToken={null} />;
}

// Mounted only under ClerkProvider — safe to read the session here.
function AuthedPurchase({ event }: { event: EventPage }) {
  const { isSignedIn, user } = useUser();
  const { getToken } = useAuth();
  const email = isSignedIn ? user?.primaryEmailAddress?.emailAddress ?? null : null;
  return (
    <PurchaseUI event={event} signedInEmail={email} getToken={isSignedIn ? getToken : null} />
  );
}

function PurchaseUI({
  event,
  signedInEmail,
  getToken,
}: {
  event: EventPage;
  signedInEmail: string | null;
  getToken: GetToken | null;
}) {
  const router = useRouter();
  const [qty, setQty] = useState<Record<string, number>>({});
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [state, setState] = useState('');
  const [postalCode, setPostalCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [order, setOrder] = useState<OrderResult | null>(null);

  // Funnel: emit ABANDONED if the buyer leaves the payment step without paying.
  const startedRef = useRef(false);
  const submittedRef = useRef(false);
  useEffect(() => {
    function onHide() {
      if (startedRef.current && !submittedRef.current) {
        trackFunnel(event.id, 'ABANDONED', true);
        startedRef.current = false;
      }
    }
    window.addEventListener('pagehide', onHide);
    return () => window.removeEventListener('pagehide', onHide);
  }, [event.id]);

  const lines = useMemo(
    () =>
      event.ticketTypes
        .filter((t) => (qty[t.id] ?? 0) > 0)
        .map((t) => ({ ticketTypeId: t.id, qty: qty[t.id] })),
    [event.ticketTypes, qty],
  );
  const displaySubtotal = event.ticketTypes.reduce((s, t) => s + (qty[t.id] ?? 0) * t.priceCents, 0);
  const allSoldOut = event.ticketTypes.every((t) => t.soldOut);

  async function startCheckout() {
    setBusy(true);
    setError(null);
    startedRef.current = true;
    const sessionId = getSessionId();
    trackFunnel(event.id, 'CHECKOUT_STARTED');
    try {
      const token = getToken ? await getToken() : null;
      const hold = await postJson<{ holdGroupId: string }>(
        '/api/holds',
        { eventId: event.id, lines, sessionId },
        token,
      );
      const address =
        state || postalCode
          ? { country: 'US', state: state || undefined, postalCode: postalCode || undefined }
          : undefined;
      const res = await postJson<OrderResult>(
        '/api/orders',
        {
          holdGroupId: hold.holdGroupId,
          // Signed-in buyers are resolved from their session server-side; email is for guests.
          email: signedInEmail ?? email,
          code: code || undefined,
          address,
          sessionId,
        },
        token,
      );
      setOrder(res);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  // ── Payment step ───────────────────────────────────────────────────────────
  if (order) {
    const isFake = order.clientSecret.includes('_secret_fake');
    return (
      <div className="rounded-2xl border border-border bg-card p-6 shadow-sm">
        <div className="flex items-baseline justify-between border-b border-border pb-4">
          <span className="text-lg font-bold">Total</span>
          <span className="text-lg font-bold">
            <Money cents={order.amountCents} currency={event.currency} />
          </span>
        </div>
        <p className="mt-3 text-xs text-muted-foreground">
          Includes any discount, sales tax, and service fee — computed by the server.
        </p>
        <div className="mt-5">
          {isFake ? (
            <DevFakePayment
              order={order}
              onSubmit={() => (submittedRef.current = true)}
              onDone={() => router.push(`/checkout/complete?dev=1&order=${order.orderId}`)}
            />
          ) : stripePromise ? (
            <Elements stripe={stripePromise} options={{ clientSecret: order.clientSecret }}>
              <StripePayForm
                order={order}
                billing={{ email: signedInEmail ?? email, state, postalCode }}
                onSubmit={() => (submittedRef.current = true)}
              />
            </Elements>
          ) : (
            <p className="text-sm text-destructive">
              Stripe publishable key is not configured — cannot render the payment form.
            </p>
          )}
        </div>
      </div>
    );
  }

  // ── Selection step ─────────────────────────────────────────────────────────
  return (
    <div className="rounded-2xl border border-border bg-card p-6 shadow-sm">
      <h2 className="text-lg font-bold tracking-[-0.01em]">Tickets</h2>

      <div className="mt-4 space-y-3">
        {event.ticketTypes.map((t) => {
          const max = Math.min(t.maxPerOrder ?? 8, t.available, 8);
          const n = qty[t.id] ?? 0;
          return (
            <div
              key={t.id}
              className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 transition-colors ${
                n > 0 ? 'border-foreground/40 bg-secondary/60' : 'border-border'
              }`}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-semibold">{t.name}</span>
                  {t.soldOut ? (
                    <Badge variant="danger">Sold out</Badge>
                  ) : (
                    t.available <= 10 && <Badge variant="warning">{t.available} left</Badge>
                  )}
                </div>
                <div className="font-mono text-sm text-muted-foreground">
                  {t.priceCents === 0 ? 'Free' : formatCents(t.priceCents, t.currency)}
                </div>
              </div>
              <Stepper
                value={n}
                max={max}
                disabled={t.soldOut}
                onChange={(v) => setQty((q) => ({ ...q, [t.id]: v }))}
              />
            </div>
          );
        })}
      </div>

      <div className="mt-5 space-y-3">
        {signedInEmail ? (
          <div className="rounded-xl border border-border bg-secondary/40 px-4 py-3 text-sm">
            <span className="text-muted-foreground">Tickets sent to </span>
            <span className="font-semibold">{signedInEmail}</span>
          </div>
        ) : (
          <div className="grid gap-1.5">
            <Label htmlFor="email">Email — tickets are sent here</Label>
            <Input
              id="email"
              type="email"
              required
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
        )}
        <div className="grid grid-cols-[1fr_96px_82px] gap-2">
          <div className="grid gap-1.5">
            <Label htmlFor="promo">Promo</Label>
            <Input id="promo" value={code} onChange={(e) => setCode(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="state">State</Label>
            <select
              id="state"
              value={state}
              onChange={(e) => setState(e.target.value)}
              className="flex h-10 w-full rounded-md border border-input bg-card px-2 text-sm text-foreground outline-none transition-colors focus-visible:border-ring"
            >
              <option value="">—</option>
              {US_STATES.map((s) => (
                <option key={s.code} value={s.code}>
                  {s.code}
                </option>
              ))}
            </select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="zip">ZIP</Label>
            <Input id="zip" inputMode="numeric" value={postalCode} onChange={(e) => setPostalCode(e.target.value)} />
          </div>
        </div>
      </div>

      {displaySubtotal > 0 && (
        <div className="mt-4 flex items-baseline justify-between border-t border-border pt-4">
          <span className="text-muted-foreground">Subtotal</span>
          <span className="font-bold">
            <Money cents={displaySubtotal} currency={event.currency} />
          </span>
        </div>
      )}

      <Button
        className="mt-4 w-full"
        size="lg"
        disabled={busy || lines.length === 0 || (!signedInEmail && !email) || allSoldOut}
        onClick={startCheckout}
      >
        {allSoldOut ? 'Sold out' : busy ? 'Reserving…' : 'Get tickets'}
      </Button>
      <p className="mt-2 text-center text-xs text-muted-foreground">
        Tickets are held for 10 minutes while you pay.
      </p>
      {error && <p className="mt-3 text-sm text-destructive">{error}</p>}
    </div>
  );
}

function Stepper({
  value,
  max,
  disabled,
  onChange,
}: {
  value: number;
  max: number;
  disabled?: boolean;
  onChange: (v: number) => void;
}) {
  const btn =
    'flex size-8 items-center justify-center rounded-full border border-border text-foreground transition-colors hover:bg-secondary disabled:opacity-40 disabled:hover:bg-transparent [&_svg]:size-3.5';
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <button
        type="button"
        aria-label="Decrease"
        className={btn}
        disabled={disabled || value <= 0}
        onClick={() => onChange(Math.max(0, value - 1))}
      >
        <Minus />
      </button>
      <span className="w-5 text-center text-sm font-semibold tabular-nums">{value}</span>
      <button
        type="button"
        aria-label="Increase"
        className={btn}
        disabled={disabled || value >= max}
        onClick={() => onChange(Math.min(max, value + 1))}
      >
        <Plus />
      </button>
    </div>
  );
}

function StripePayForm({
  order,
  billing,
  onSubmit,
}: {
  order: OrderResult;
  billing: { email: string | null; state: string; postalCode: string };
  onSubmit: () => void;
}) {
  const stripe = useStripe();
  const elements = useElements();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function pay() {
    if (!stripe || !elements) return;
    setBusy(true);
    setError(null);
    onSubmit();
    const { error: err } = await stripe.confirmPayment({
      elements,
      confirmParams: {
        return_url: `${window.location.origin}/checkout/complete?order=${order.orderId}`,
      },
    });
    if (err) setError(err.message ?? 'Payment failed');
    setBusy(false);
  }

  return (
    <>
      <PaymentElement
        options={{
          defaultValues: {
            billingDetails: {
              email: billing.email ?? undefined,
              address:
                billing.state || billing.postalCode
                  ? {
                      country: 'US',
                      state: billing.state || undefined,
                      postal_code: billing.postalCode || undefined,
                    }
                  : undefined,
            },
          },
        }}
      />
      <Button className="mt-4 w-full" size="lg" disabled={busy || !stripe} onClick={pay}>
        {busy ? 'Processing…' : 'Pay now'}
      </Button>
      {error && <p className="mt-3 text-sm text-destructive">{error}</p>}
    </>
  );
}

// Dev-only path — visible ONLY when the API issued a Fake provider clientSecret (no Stripe keys).
// Drives the same webhook finalization path as production (HR-5).
function DevFakePayment({
  order,
  onSubmit,
  onDone,
}: {
  order: OrderResult;
  onSubmit: () => void;
  onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function simulate() {
    setBusy(true);
    setError(null);
    onSubmit();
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
      <p className="rounded-lg bg-secondary p-3 text-xs text-muted-foreground">
        Dev mode: the API is running the Fake settlement provider (no Stripe keys), so there is no
        real payment form.
      </p>
      <Button className="mt-3 w-full" size="lg" disabled={busy} onClick={simulate}>
        {busy ? 'Simulating…' : 'Simulate successful payment (dev only)'}
      </Button>
      {error && <p className="mt-3 text-sm text-destructive">{error}</p>}
    </>
  );
}
