import { and, asc, between, eq, isNotNull } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { orders } from '../../db/schema/ordering';
import { processedWebhookEvents } from '../../db/schema/settlement';
import { markOrderPaid, InventoryUnavailableError } from './inventory';
import type { PaymentIntentState, SettlementProvider } from '../settlement/settlement-provider';

type AnyDb = PgDatabase<any, any, any>;

// Only the polling method is needed here — keeps the dependency narrow + trivially fakeable.
type PaymentReader = Pick<SettlementProvider, 'retrievePaymentIntent'>;

export interface ReconcileResult {
  checked: number; // orders we asked Stripe about
  recovered: number; // orders finalized here because their succeeded webhook never arrived
  diverged: number; // paid at Stripe but no longer fulfillable (sold out) — needs a refund
  mismatched: number; // Stripe amount ≠ the order's server-computed amount — anomaly, not finalized
}

export interface ReconcileOptions {
  // Don't touch orders younger than this — give the real webhook time to arrive first.
  minAgeMs?: number;
  // Don't reconcile ancient orders — anything this old that's still PENDING_PAYMENT was abandoned
  // (its hold/reservation was swept long ago); bounding the window keeps the scan cheap.
  maxAgeMs?: number;
  batchSize?: number;
}

const DEFAULT_MIN_AGE_MS = 10 * 60 * 1000; // 10 min — past the webhook-should-have-arrived window
const DEFAULT_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000; // 3 days
const DEFAULT_BATCH = 200;

// 9.6 webhook safety-net. Order finalization is webhook-driven (HR-5); if Stripe's
// `payment_intent.succeeded` is ever lost, the buyer paid but the order sits in PENDING_PAYMENT
// forever. This periodically asks Stripe the true state of such orders and finalizes any that
// actually succeeded — fully idempotent (the same processed_webhook_events dedup + markOrderPaid's
// status guard as the live path), so it can never double-charge or oversell, and a later real
// webhook is a no-op. Network calls happen OUTSIDE the DB tx (HR-4).
export async function reconcilePendingPayments(
  db: AnyDb,
  settlement: PaymentReader,
  opts: ReconcileOptions = {},
  now: Date = new Date(),
): Promise<ReconcileResult> {
  const minAge = opts.minAgeMs ?? DEFAULT_MIN_AGE_MS;
  const maxAge = opts.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
  const oldest = new Date(now.getTime() - maxAge);
  const newest = new Date(now.getTime() - minAge);

  const candidates = await db
    .select({ id: orders.id, paymentIntentId: orders.paymentIntentId, amountCents: orders.amountCents })
    .from(orders)
    .where(
      and(
        eq(orders.status, 'PENDING_PAYMENT'),
        isNotNull(orders.paymentIntentId),
        between(orders.createdAt, oldest, newest),
      ),
    )
    // Oldest first: under a sustained webhook outage the at-risk (closest to aging out) orders are
    // always processed before younger ones, so the batch cap can't starve them.
    .orderBy(asc(orders.createdAt))
    .limit(opts.batchSize ?? DEFAULT_BATCH);

  let recovered = 0;
  let diverged = 0;
  let mismatched = 0;

  for (const o of candidates) {
    const pi = o.paymentIntentId as string;
    const state: PaymentIntentState = await settlement.retrievePaymentIntent(pi); // HR-4: outside tx
    if (state.status !== 'succeeded') continue; // still in flight / abandoned — leave to the sweeper

    // INV-5 — the PI was created with the order's server-computed amount; if Stripe now reports a
    // different amount, something is wrong (tampering / bug). Do NOT finalize on a guess — flag it.
    if (state.amountCents != null && state.amountCents !== o.amountCents) {
      mismatched++;
      continue;
    }

    try {
      const outcome = await db.transaction(async (tx) => {
        // Synthetic, deterministic event id ⇒ re-running reconciliation for the same PI is a no-op
        // (dedup conflict). A later REAL webhook has a different id but markOrderPaid is status-
        // guarded, so it too is a safe no-op.
        const inserted = await tx
          .insert(processedWebhookEvents)
          .values({ eventId: `recon:${pi}`, type: 'reconciliation.payment_succeeded' })
          .onConflictDoNothing()
          .returning({ eventId: processedWebhookEvents.eventId });
        if (inserted.length === 0) return 'duplicate' as const;

        const { alreadyFinalized } = await markOrderPaid(tx, {
          orderId: o.id,
          payment: { paymentIntentId: pi, amountCents: state.amountCents ?? undefined },
        });
        return alreadyFinalized ? ('duplicate' as const) : ('finalized' as const);
      });
      if (outcome === 'finalized') recovered++;
    } catch (e) {
      // Paid at Stripe but the inventory is gone (sold out before the lost webhook was recovered).
      // Surface it for a refund (F5) rather than overselling; keep going with the rest of the batch.
      if (e instanceof InventoryUnavailableError) {
        diverged++;
        continue;
      }
      throw e;
    }
  }

  return { checked: candidates.length, recovered, diverged, mismatched };
}
