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
// presentation changes:
//   select  → POST /api/holds (10-min hold)  → POST /api/orders (priced server-side, INV-5)
//   pay     → Stripe PaymentElement confirm (card data never touches our servers)
//   →       Stripe webhook finalizes the order (HR-5); /checkout/complete shows the outcome.
//
// Money-safety: the selection step shows only the client-side *subtotal*. The real service fee +
// sales tax + total are computed by the server at order creation (INV-5) and shown at the payment
// step — never a guessed fee in the UI. (The mobile comp hardcoded a 12% fee in its sheet footer;
// we intentionally keep the truthful "calculated at checkout" treatment instead.)
//
// Two presentations, ONE state machine: at lg+ the buy card rides the sticky right rail; below lg a
// fixed bottom price bar opens a bottom sheet that hosts the same tiers / details / payment. Both
// render from this single component, so selection state never diverges between surfaces.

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

// True at the Tailwind `lg` breakpoint. SSR-safe: starts false, corrects after mount. Used only to
// mount the Stripe payment form on exactly ONE surface (the order is set post-interaction, so this
// has already resolved by then — no flash). The selection UI renders on both surfaces via CSS.
function useIsDesktop() {
  const [isDesktop, setIsDesktop] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const update = () => setIsDesktop(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);
  return isDesktop;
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
  const isDesktop = useIsDesktop();
  const [qty, setQty] = useState<Record<string, number>>({});
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [state, setState] = useState('');
  const [postalCode, setPostalCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [order, setOrder] = useState<OrderResult | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const sheetRef = useRef<HTMLDivElement>(null);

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

  // While the mobile sheet is open: lock body scroll and close on Escape.
  useEffect(() => {
    if (!sheetOpen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSheetOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, [sheetOpen]);

  // The sheet stays mounted (it animates via transform), so mark it `inert` when closed — this
  // removes it from the a11y tree AND the tab order, so the off-screen dialog and its controls
  // don't leak to screen readers / keyboard users. (`inert` set via the DOM prop for cross-version
  // safety vs. passing it as a JSX attribute.)
  useEffect(() => {
    const el = sheetRef.current;
    if (el) el.inert = !sheetOpen;
  }, [sheetOpen]);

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
  const has = count > 0;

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
  const fromLabel =
    priceFrom == null ? '—' : priceFrom === 0 ? 'Free' : formatCents(priceFrom, event.currency);
  const canCheckout = lines.length > 0 && Boolean(signedInEmail || email) && !allSoldOut;
  const ctaLabel = allSoldOut ? 'Sold out' : busy ? 'Reserving…' : 'Get tickets';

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
  const monoLabel = 'font-mono text-[11px] uppercase tracking-[0.1em] text-muted-foreground';

  // Shared selection pieces, composed differently per surface (desktop card vs mobile sheet). Both
  // surfaces stay mounted (CSS-toggled), so each <BuyerDetails> needs a distinct `idPrefix` —
  // otherwise the email/promo/state/zip ids collide and every <Label htmlFor> binds to the first
  // (hidden desktop) input. TierRows has no ids, so one shared element is safe.
  const tierRows = <TierRows event={event} qty={qty} setQty={setQty} />;
  const buyerDetails = (prefix: string) => (
    <BuyerDetails
      idPrefix={prefix}
      signedInEmail={signedInEmail}
      email={email}
      setEmail={setEmail}
      code={code}
      setCode={setCode}
      state={state}
      setState={setState}
      postalCode={postalCode}
      setPostalCode={setPostalCode}
    />
  );
  const paymentForm = order ? (
    <PaymentForm
      order={order}
      billing={{ email: signedInEmail ?? email, state, postalCode }}
      onSubmit={() => (submittedRef.current = true)}
      onDevDone={() => router.push(`/checkout/complete?dev=1&order=${order.orderId}`)}
    />
  ) : null;

  // "From" price + date/doors + truthful urgency — the desktop card's header (the mobile bar shows
  // its own condensed "From" price, so this block is desktop-only).
  const fromHeader = (
    <div className="border-b border-border px-6 py-5">
      <div className="flex items-baseline justify-between gap-3">
        <div>
          <div className={`${monoLabel} mb-1.5`}>From</div>
          <div className="text-[32px] font-extrabold leading-none tracking-[-0.02em] text-foreground">
            {fromLabel}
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
  );

  // ── Desktop buy card (lg+) — unchanged behavior; hidden below lg. ────────────
  // When an order exists we only mount the payment form here on desktop; on mobile the same form
  // lives in the sheet (gated below), so Stripe Elements is never mounted twice for one order.
  const desktopCard = order ? (
    isDesktop ? (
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
        <div className="px-6 py-5">{paymentForm}</div>
      </div>
    ) : null
  ) : (
    <div className={cardClass}>
      {fromHeader}

      {/* TICKET TIERS */}
      <div className="flex items-center justify-between px-[18px] pt-3.5">
        <span className={monoLabel}>Select tickets</span>
        <span className="font-mono text-[11px] tracking-[0.04em] text-muted-foreground">
          {event.ticketTypes.length} {event.ticketTypes.length === 1 ? 'type' : 'types'}
        </span>
      </div>
      <div className="flex max-h-[296px] flex-col gap-2.5 overflow-y-auto px-[18px] pb-4 pt-3">
        {tierRows}
      </div>

      {/* BUYER DETAILS (required for guest checkout + sales-tax calc) */}
      <div className="px-6 pb-1">{buyerDetails('d')}</div>

      {/* SUMMARY + CTA */}
      <div className="px-6 pb-6 pt-2">
        <Summary count={count} subtotal={displaySubtotal} currency={event.currency} />
        <Button
          className="mt-4 w-full rounded-full"
          size="lg"
          disabled={busy || !canCheckout}
          onClick={startCheckout}
        >
          {ctaLabel}
        </Button>
        <Reassurance />
        {error && <p className="mt-3 text-center text-sm text-destructive">{error}</p>}
      </div>
    </div>
  );

  return (
    <>
      <div className="lg:w-[360px]">
        {/* Desktop only — the sticky right-rail card. */}
        <div className="hidden lg:block">{desktopCard}</div>
        {/* Share stays available on both surfaces (sits at the end of mobile content). */}
        {!order && <ShareRow title={event.title} />}
      </div>

      {/* ── Mobile sticky price bar (below lg) ── */}
      <div
        className="fixed inset-x-0 bottom-0 z-30 flex items-center gap-3.5 border-t border-border bg-card/95 px-[18px] py-3 shadow-[0_-6px_24px_rgba(0,0,0,0.06)] backdrop-blur-md lg:hidden"
        style={{ paddingBottom: 'calc(0.75rem + env(safe-area-inset-bottom))' }}
      >
        <div className="shrink-0">
          <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground">
            {has ? `${count} ${count === 1 ? 'ticket' : 'tickets'}` : 'From'}
          </div>
          <div className="text-[22px] font-extrabold leading-tight tracking-[-0.02em] text-foreground">
            {has ? <Money cents={displaySubtotal} currency={event.currency} /> : fromLabel}
          </div>
        </div>
        <button
          type="button"
          onClick={() => setSheetOpen(true)}
          disabled={allSoldOut}
          className="flex-1 rounded-full bg-foreground px-4 py-[15px] text-center text-[16px] font-bold text-background transition-transform active:scale-[0.98] disabled:bg-muted disabled:text-muted-foreground"
        >
          {allSoldOut
            ? 'Sold out'
            : order
              ? 'Continue checkout'
              : has
                ? 'Review & checkout'
                : 'Get tickets'}
        </button>
      </div>

      {/* ── Mobile bottom sheet (below lg) ── */}
      <div
        onClick={() => setSheetOpen(false)}
        className="fixed inset-0 z-40 bg-[rgba(15,18,22,0.4)] transition-opacity duration-200 lg:hidden"
        style={{ opacity: sheetOpen ? 1 : 0, pointerEvents: sheetOpen ? 'auto' : 'none' }}
        aria-hidden={!sheetOpen}
      />
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-label={order ? 'Checkout' : 'Select tickets'}
        className="fixed inset-x-0 bottom-0 z-50 flex max-h-[88dvh] flex-col rounded-t-[24px] bg-card shadow-[0_-12px_40px_rgba(0,0,0,0.18)] transition-transform duration-300 [transition-timing-function:cubic-bezier(.32,.72,0,1)] lg:hidden"
        style={{ transform: sheetOpen ? 'translateY(0)' : 'translateY(100%)' }}
      >
        {/* grabber + header */}
        <div className="flex-none pt-2.5">
          <div className="mx-auto h-[5px] w-10 rounded-full bg-border" />
        </div>
        <div className="flex flex-none items-center justify-between border-b border-border px-5 py-3.5">
          <div>
            <div className="text-[18px] font-extrabold tracking-[-0.02em] text-foreground">
              {order ? 'Checkout' : 'Select tickets'}
            </div>
            <div className="mt-0.5 font-mono text-[11px] tracking-[0.04em] text-muted-foreground">
              {order
                ? 'Fee & tax computed by the server'
                : `${event.ticketTypes.length} ${event.ticketTypes.length === 1 ? 'type' : 'types'} · scroll for more`}
            </div>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={() => setSheetOpen(false)}
            className="flex size-8 items-center justify-center rounded-full bg-secondary text-[16px] text-muted-foreground transition-transform active:scale-[0.98]"
          >
            ✕
          </button>
        </div>

        {order ? (
          // Payment step — the same Stripe / dev form, hosted inside the sheet. Only mounted below
          // lg; on desktop the form lives in the card instead (so Elements mounts exactly once).
          !isDesktop ? (
            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
              <div className="flex items-baseline justify-between pb-4">
                <span className="text-[15px] font-extrabold text-foreground">Total</span>
                <span className="font-mono text-[22px] font-bold text-foreground">
                  <Money cents={order.amountCents} currency={event.currency} />
                </span>
              </div>
              {paymentForm}
            </div>
          ) : null
        ) : (
          <>
            {/* scrollable tiers + buyer details */}
            <div className="relative min-h-0 flex-1">
              <div className="tier-scroll flex h-full flex-col gap-2.5 overflow-y-auto px-5 pb-5 pt-3.5">
                {tierRows}
                <div className="pt-1">{buyerDetails('m')}</div>
              </div>
              <div className="pointer-events-none absolute inset-x-0 bottom-0 h-6 bg-gradient-to-t from-card to-transparent" />
            </div>

            {/* summary + CTA */}
            <div
              className="flex-none border-t border-border px-5 pt-3.5"
              style={{ paddingBottom: 'calc(1rem + env(safe-area-inset-bottom))' }}
            >
              <Summary count={count} subtotal={displaySubtotal} currency={event.currency} />
              <Button
                className="mt-3.5 w-full rounded-full"
                size="lg"
                disabled={busy || !canCheckout}
                onClick={startCheckout}
              >
                {ctaLabel}
              </Button>
              {error && <p className="mt-3 text-center text-sm text-destructive">{error}</p>}
            </div>
          </>
        )}
      </div>
    </>
  );
}

// Subtotal + the truthful "calculated at checkout" line (no guessed fee — INV-5).
function Summary({
  count,
  subtotal,
  currency,
}: {
  count: number;
  subtotal: number;
  currency: string;
}) {
  return (
    <>
      <div className="flex items-center justify-between py-2.5">
        <span className="text-sm text-muted-foreground">
          {count > 0 ? `${count} ${count === 1 ? 'ticket' : 'tickets'}` : 'No tickets selected'}
        </span>
        <span className="font-mono text-sm font-semibold text-foreground">
          <Money cents={subtotal} currency={currency} />
        </span>
      </div>
      <div className="flex items-center justify-between border-t border-border pt-2.5">
        <span className="text-[13px] text-muted-foreground">Taxes &amp; service fee</span>
        <span className="text-[13px] text-muted-foreground">Calculated at checkout</span>
      </div>
    </>
  );
}

function Reassurance() {
  return (
    <div className="mt-3.5 flex items-center justify-center gap-1.5">
      <span className="size-[5px] rounded-full bg-accent" />
      <span className="font-mono text-[11px] tracking-[0.04em] text-muted-foreground">
        Mobile tickets · transfer anytime · secure checkout
      </span>
    </div>
  );
}

function TierRows({
  event,
  qty,
  setQty,
}: {
  event: EventPage;
  qty: Record<string, number>;
  setQty: React.Dispatch<React.SetStateAction<Record<string, number>>>;
}) {
  return (
    <>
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
    </>
  );
}

function BuyerDetails({
  idPrefix,
  signedInEmail,
  email,
  setEmail,
  code,
  setCode,
  state,
  setState,
  postalCode,
  setPostalCode,
}: {
  // Distinguishes this instance's input ids from the other surface's (both stay mounted).
  idPrefix: string;
  signedInEmail: string | null;
  email: string;
  setEmail: (v: string) => void;
  code: string;
  setCode: (v: string) => void;
  state: string;
  setState: (v: string) => void;
  postalCode: string;
  setPostalCode: (v: string) => void;
}) {
  const emailId = `${idPrefix}-email`;
  const promoId = `${idPrefix}-promo`;
  const stateId = `${idPrefix}-state`;
  const zipId = `${idPrefix}-zip`;
  return (
    <div className="space-y-3">
      {signedInEmail ? (
        <div className="rounded-xl border border-border bg-secondary/60 px-4 py-3 text-sm">
          <span className="text-muted-foreground">Tickets sent to </span>
          <span className="font-semibold text-foreground">{signedInEmail}</span>
        </div>
      ) : (
        <div className="grid gap-1.5">
          <Label htmlFor={emailId}>Email — tickets are sent here</Label>
          <Input
            id={emailId}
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
          <Label htmlFor={promoId}>Promo</Label>
          <Input id={promoId} value={code} onChange={(e) => setCode(e.target.value)} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={stateId}>State</Label>
          <select
            id={stateId}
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
          <Label htmlFor={zipId}>ZIP</Label>
          <Input
            id={zipId}
            inputMode="numeric"
            value={postalCode}
            onChange={(e) => setPostalCode(e.target.value)}
          />
        </div>
      </div>
    </div>
  );
}

// The Stripe (or dev-fake) payment form, shared by the desktop card and the mobile sheet.
function PaymentForm({
  order,
  billing,
  onSubmit,
  onDevDone,
}: {
  order: OrderResult;
  billing: { email: string | null; state: string; postalCode: string };
  onSubmit: () => void;
  onDevDone: () => void;
}) {
  const isFake = order.clientSecret.includes('_secret_fake');
  if (isFake) {
    return <DevFakePayment order={order} onSubmit={onSubmit} onDone={onDevDone} />;
  }
  if (stripePromise) {
    return (
      <Elements stripe={stripePromise} options={{ clientSecret: order.clientSecret }}>
        <StripePayForm order={order} billing={billing} onSubmit={onSubmit} />
      </Elements>
    );
  }
  return (
    <p className="text-sm text-destructive">
      Stripe publishable key is not configured — cannot render the payment form.
    </p>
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
    'flex size-[34px] items-center justify-center rounded-lg border border-border text-[18px] leading-none text-foreground transition-colors hover:bg-secondary active:scale-[0.98] disabled:opacity-40 disabled:hover:bg-transparent';
  return (
    <div className="flex shrink-0 items-center gap-3.5">
      <button
        type="button"
        aria-label="Decrease"
        className={btn}
        disabled={disabled || value <= 0}
        onClick={() => onChange(Math.max(0, value - 1))}
      >
        −
      </button>
      <span className="min-w-[18px] text-center text-[17px] font-extrabold tabular-nums text-foreground">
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
