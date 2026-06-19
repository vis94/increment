import Link from 'next/link';
import { MarketingNudge } from './MarketingNudge';

// Confirmation landing. Two ways a buyer arrives here:
//   • real Stripe: redirected from confirmPayment with ?payment_intent=…&redirect_status=…
//   • dev fake:    pushed here with ?dev=1 after the simulated webhook
// Either way the order is FINALIZED by the webhook (HR-5), not by this page — so we show the
// outcome of the redirect, not an authoritative "paid" we computed ourselves. Tickets are
// delivered by email (Phase 4); this page just closes the loop.
export default async function CheckoutCompletePage({
  searchParams,
}: {
  searchParams: Promise<{ redirect_status?: string; dev?: string; order?: string }>;
}) {
  const { redirect_status, dev, order } = await searchParams;
  const succeeded = dev === '1' || redirect_status === 'succeeded';
  const processing = redirect_status === 'processing';

  return (
    <div className="card" style={{ textAlign: 'center', padding: '2.5rem 1.5rem' }}>
      {succeeded ? (
        <>
          <h1 className="success">You're in! 🎟️</h1>
          <p>
            Your payment went through and your order is confirmed. Your tickets will arrive by
            email shortly.
          </p>
          {dev === '1' && (
            <p className="muted">
              (Dev mode: payment was simulated via the Fake settlement provider.)
            </p>
          )}
          {order && <MarketingNudge orderId={order} />}
        </>
      ) : processing ? (
        <>
          <h1>Payment processing…</h1>
          <p>
            Your payment is being processed. We'll email your tickets as soon as it clears — no
            need to pay again.
          </p>
        </>
      ) : (
        <>
          <h1 className="error">Payment not completed</h1>
          <p>
            We couldn't confirm a successful payment. If you were charged, your tickets will still
            arrive once the payment clears; otherwise, please try again.
          </p>
        </>
      )}
      <p style={{ marginTop: '1.5rem' }}>
        <Link href="/" className="btn secondary">
          Back to events
        </Link>
      </p>
    </div>
  );
}
