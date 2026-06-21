'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth, useUser } from '@clerk/nextjs';
import { loadStripe } from '@stripe/stripe-js';
import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { formatCents } from '@/lib/money';
import { US_STATES } from '@/lib/locations';
import { getSessionId, trackFunnel } from '@/lib/funnel';
import type { EventPage } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Money } from '@/components/Money';

type GetToken = () => Promise<string | null>;

// Checkout state machine (§7 from the buyer's seat) — logic identical to the original; only the
// presentation is themed to the Studio buyer design:
//   select  → POST /api/holds (10-min hold)  → POST /api/orders (priced server-side, INV-5)
//   pay     → Stripe PaymentElement confirm (card data never touches our servers)
//   →       Stripe webhook finalizes the order (HR-5); /checkout/complete shows the outcome.
//
// Money-safety: the selection step shows only the client-side *subtotal*. The real service fee +
// sales tax + total are computed by the server at order creation (INV-5) and shown at the payment
// step — never a guessed fee in the UI.

const STRIPE_PK = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
const stripePromise = STRIPE_PK ? loadStripe(STRIPE_PK) : null;

interface OrderResult {
  orderId: string;
  clientSecret: string;
  amountCents: number;
}

function shortDate(iso: string | null, tz: string | null): string | null {
  if (!iso) return null;
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: tz ?? 'UTC',
  }).format(new Date(iso));
}

function timeOnly(iso: string | null, tz: string | null): string | null {
  if (!iso) return null;
  return new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: tz ?? 'UTC',
  }).format(new Date(iso));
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
  const count = event.ticketTypes.reduce((s, t) => s + (qty[t.id] ?? 0), 0);
  const displaySubtotal = event.ticketTypes.reduce((s, t) => s + (qty[t.id] ?? 0) * t.priceCents, 0);
  const allSoldOut = event.ticketTypes.length > 0 && event.ticketTypes.every((t) => t.soldOut);

  // "From $X" — cheapest live ticket type (falls back to cheapest overall).
  const live = event.ticketTypes.filter((t) => !t.soldOut);
  const priceFrom = (live.length ? live : event.ticketTypes).reduce<number | null>(
    (min, t) => (min == null ? t.priceCents : Math.min(min, t.priceCents)),
    null,
  );
  // Truthful urgency — only when a live tier is genuinely low on stock.
  const lowestAvail = live.reduce<number | null>(
    (m, t) => (m == null ? t.available : Math.min(m, t.available)),
    null,
  );
  const showUrgency = !allSoldOut && lowestAvail != null && lowestAvail <= 10;

  const dateLabel = shortDate(event.startsAt, event.timezone);
  const doorsLabel = timeOnly(event.doorsAt, event.timezone);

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

  const cardClass =
    'overflow-hidden rounded-[20px] border border-border bg-card shadow-[0_12px_40px_rgba(0,0,0,0.07)]';

  // ── Payment step ───────────────────────────────────────────────────────────
  if (order) {
    const isFake = order.clientSecret.includes('_secret_fake');
    return (
      <div className={cardClass}>
        <div className="border-b border-border px-6 py-5">
          <div className="flex items-baseline justify-between">
            <span className="text-[15px] font-extrabold text-foreground">Total</span>
            <span className="font-mono text-[22px] font-bold text-foreground">
              <Money cents={order.amountCents} currency={event.currency} />
            </span>
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            Includes any discount, sales tax, and service fee — computed by the server.
          </p>
        </div>
        <div className="px-6 py-5">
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
  const monoLabel = 'font-mono text-[11px] uppercase tracking-[0.1em] text-muted-foreground';
  return (
    <div className="lg:w-[360px]">
      <div className={cardClass}>
        {/* HEADER — From price + date/doors + truthful urgency */}
        <div className="border-b border-border px-6 py-5">
          <div className="flex items-baseline justify-between gap-3">
            <div>
              <div className={`${monoLabel} mb-1.5`}>From</div>
              <div className="text-[32px] font-extrabold leading-none tracking-[-0.02em] text-foreground">
                {priceFrom == null ? '—' : priceFrom === 0 ? 'Free' : formatCents(priceFrom, event.currency)}
              </div>
            </div>
            {(dateLabel || doorsLabel) && (
              <div className="text-right">
                {dateLabel && (
                  <div className="font-mono text-[11px] tracking-[0.06em] text-muted-foreground">
                    {dateLabel}
                  </div>
                )}
                {doorsLabel && (
                  <div className="font-mono text-[11px] tracking-[0.06em] text-muted-foreground">
                    Doors {doorsLabel}
                  </div>
                )}
              </div>
            )}
          </div>
          {showUrgency && (
            <div className="mt-3.5 flex items-center gap-2 rounded-[10px] border border-accent/40 bg-accent/10 px-3 py-2.5">
              <span className="size-[7px] shrink-0 rounded-full bg-accent" />
              <span className="text-[13px] font-semibold text-accent-foreground">
                Selling fast — only {lowestAvail} left at one tier
              </span>
            </div>
          )}
        </div>

        {/* TICKET TIERS */}
        <div className="flex items-center justify-between px-[18px] pt-3.5">
          <span className={monoLabel}>Select tickets</span>
          <span className="font-mono text-[11px] tracking-[0.04em] text-muted-foreground">
            {event.ticketTypes.length} {event.ticketTypes.length === 1 ? 'type' : 'types'}
          </span>
        </div>
        <div className="flex max-h-[296px] flex-col gap-2.5 overflow-y-auto px-[18px] pb-4 pt-3">
          {event.ticketTypes.map((t) => {
            const max = Math.min(t.maxPerOrder ?? 8, t.available, 8);
            const n = qty[t.id] ?? 0;
            const on = n > 0;
            const leftLabel = t.soldOut
              ? 'Sold out'
              : t.available <= 10
                ? `${t.available} left`
                : 'Available';
            return (
              <div
                key={t.id}
                className={`rounded-[14px] border px-4 py-3.5 transition-colors ${
                  on ? 'border-accent bg-accent/[0.06]' : 'border-border bg-card'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[15px] font-bold text-foreground">{t.name}</div>
                    {t.description && (
                      <div className="mt-0.5 text-[12.5px] leading-snug text-muted-foreground">
                        {t.description}
                      </div>
                    )}
                  </div>
                  <div className="shrink-0 text-[16px] font-extrabold text-foreground">
                    {t.priceCents === 0 ? 'Free' : formatCents(t.priceCents, t.currency)}
                  </div>
                </div>
                <div className="mt-3 flex items-center justify-between">
                  <span className="font-mono text-[11px] tracking-[0.04em] text-muted-foreground">
                    {leftLabel}
                  </span>
                  <Stepper
                    value={n}
                    max={max}
                    disabled={t.soldOut}
                    onChange={(v) => setQty((q) => ({ ...q, [t.id]: v }))}
                  />
                </div>
              </div>
            );
          })}
        </div>

        {/* BUYER DETAILS (required for guest checkout + sales-tax calc) */}
        <div className="space-y-3 px-6 pb-1">
          {signedInEmail ? (
            <div className="rounded-xl border border-border bg-secondary/60 px-4 py-3 text-sm">
              <span className="text-muted-foreground">Tickets sent to </span>
              <span className="font-semibold text-foreground">{signedInEmail}</span>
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
              <Input
                id="zip"
                inputMode="numeric"
                value={postalCode}
                onChange={(e) => setPostalCode(e.target.value)}
              />
            </div>
          </div>
        </div>

        {/* SUMMARY + CTA */}
        <div className="px-6 pb-6 pt-2">
          <div className="flex items-center justify-between py-2.5">
            <span className="text-sm text-muted-foreground">
              {count > 0 ? `${count} ${count === 1 ? 'ticket' : 'tickets'}` : 'No tickets selected'}
            </span>
            <span className="font-mono text-sm font-semibold text-foreground">
              <Money cents={displaySubtotal} currency={event.currency} />
            </span>
          </div>
          <div className="flex items-center justify-between border-t border-border pt-2.5">
            <span className="text-[13px] text-muted-foreground">Taxes &amp; service fee</span>
            <span className="text-[13px] text-muted-foreground">Calculated at checkout</span>
          </div>

          <Button
            className="mt-4 w-full rounded-full"
            size="lg"
            disabled={busy || lines.length === 0 || (!signedInEmail && !email) || allSoldOut}
            onClick={startCheckout}
          >
            {allSoldOut ? 'Sold out' : busy ? 'Reserving…' : 'Get tickets'}
          </Button>

          <div className="mt-3.5 flex items-center justify-center gap-1.5">
            <span className="size-[5px] rounded-full bg-accent" />
            <span className="font-mono text-[11px] tracking-[0.04em] text-muted-foreground">
              Mobile tickets · transfer anytime · secure checkout
            </span>
          </div>
          {error && <p className="mt-3 text-center text-sm text-destructive">{error}</p>}
        </div>
      </div>

      <ShareRow title={event.title} />
    </div>
  );
}

function ShareRow({ title }: { title: string }) {
  const [copied, setCopied] = useState(false);
  async function share() {
    const url = typeof window !== 'undefined' ? window.location.href : '';
    if (navigator.share) {
      try {
        await navigator.share({ title, url });
        return;
      } catch {
        /* user cancelled — fall through to copy */
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      /* ignore */
    }
  }
  return (
    <div className="mt-3.5">
      <button
        type="button"
        onClick={share}
        className="w-full rounded-xl border border-border bg-card px-4 py-3 text-sm font-semibold text-foreground transition-colors hover:bg-secondary"
      >
        {copied ? 'Link copied ✓' : 'Share this event'}
      </button>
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
    'flex size-[30px] items-center justify-center rounded-lg border border-border text-[18px] leading-none text-foreground transition-colors hover:bg-secondary disabled:opacity-40 disabled:hover:bg-transparent';
  return (
    <div className="flex shrink-0 items-center gap-3">
      <button
        type="button"
        aria-label="Decrease"
        className={btn}
        disabled={disabled || value <= 0}
        onClick={() => onChange(Math.max(0, value - 1))}
      >
        −
      </button>
      <span className="min-w-4 text-center text-[16px] font-extrabold tabular-nums text-foreground">
        {value}
      </span>
      <button
        type="button"
        aria-label="Increase"
        className={btn}
        disabled={disabled || value >= max}
        onClick={() => onChange(Math.min(max, value + 1))}
      >
        +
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
      <Button className="mt-4 w-full rounded-full" size="lg" disabled={busy || !stripe} onClick={pay}>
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
      <Button className="mt-3 w-full rounded-full" size="lg" disabled={busy} onClick={simulate}>
        {busy ? 'Simulating…' : 'Simulate successful payment (dev only)'}
      </Button>
      {error && <p className="mt-3 text-sm text-destructive">{error}</p>}
    </>
  );
}
