import Link from 'next/link';
import { ArrowRight, Check, Clock, X } from 'lucide-react';
import { MarketingNudge } from './MarketingNudge';

// Confirmation landing. Two ways a buyer arrives here:
//   • real Stripe: redirected from confirmPayment with ?payment_intent=…&redirect_status=…
//   • dev fake:    pushed here with ?dev=1 after the simulated webhook
// Either way the order is FINALIZED by the webhook (HR-5), not by this page — so we show the outcome
// of the redirect, not an authoritative "paid". Tickets are delivered by email (Phase 4) + live in
// the buyer's account; this page closes the loop. Now on the buyer design system (was legacy).
export const dynamic = 'force-dynamic';

export default async function CheckoutCompletePage({
  searchParams,
}: {
  searchParams: Promise<{ redirect_status?: string; dev?: string; order?: string }>;
}) {
  const { redirect_status, dev, order } = await searchParams;
  const state: 'success' | 'processing' | 'failed' =
    dev === '1' || redirect_status === 'succeeded'
      ? 'success'
      : redirect_status === 'processing'
        ? 'processing'
        : 'failed';

  const icon =
    state === 'success' ? (
      <span className="flex size-14 items-center justify-center rounded-full bg-accent">
        <Check className="size-7 text-accent-foreground" />
      </span>
    ) : state === 'processing' ? (
      <span className="flex size-14 items-center justify-center rounded-full bg-warning/15">
        <Clock className="size-7 text-warning" />
      </span>
    ) : (
      <span className="flex size-14 items-center justify-center rounded-full bg-destructive/15">
        <X className="size-7 text-destructive" />
      </span>
    );

  const heading =
    state === 'success' ? 'You’re in!' : state === 'processing' ? 'Payment processing…' : 'Payment not completed';

  const body =
    state === 'success'
      ? 'Your payment went through and your order is confirmed. Your tickets are in your account and on their way to your email.'
      : state === 'processing'
        ? 'Your payment is being processed. We’ll email your tickets as soon as it clears — no need to pay again.'
        : 'We couldn’t confirm a successful payment. If you were charged, your tickets will still arrive once it clears; otherwise, please try again.';

  return (
    <div className="mx-auto flex max-w-[480px] flex-col items-center px-6 py-16 text-center sm:py-24">
      <div className="w-full rounded-2xl border border-border bg-card p-8 shadow-sm">
        <div className="flex justify-center">{icon}</div>
        <h1 className="mt-5 text-2xl font-extrabold tracking-[-0.02em]">{heading}</h1>
        <p className="mx-auto mt-2 max-w-[40ch] text-[15px] leading-relaxed text-muted-foreground">
          {body}
        </p>

        {dev === '1' && (
          <p className="mt-3 font-mono text-[11px] uppercase tracking-[0.08em] text-muted-foreground">
            Dev mode · payment simulated (Fake provider)
          </p>
        )}

        <div className="mt-7 flex flex-col items-center gap-3 sm:flex-row sm:justify-center">
          {state === 'success' && (
            <Link
              href="/account/tickets"
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-full bg-foreground px-6 py-3 text-sm font-semibold text-background transition-opacity hover:opacity-90 sm:w-auto"
            >
              View my tickets <ArrowRight className="size-4" />
            </Link>
          )}
          <Link
            href="/"
            className="inline-flex w-full items-center justify-center rounded-full border border-border px-6 py-3 text-sm font-semibold transition-colors hover:bg-secondary sm:w-auto"
          >
            Back to events
          </Link>
        </div>

        {state === 'success' && order && <MarketingNudge orderId={order} />}
      </div>
    </div>
  );
}
