import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import {
  ticketInventory,
  holdGroups,
  holds,
  orders,
  orderItems,
  orderEvents,
} from '../../db/schema/ordering';
import { organizerEarnings, payments } from '../../db/schema/settlement';
import { enqueueInTx } from '../../shared/queue/outbox';
import { JOB } from '../../shared/queue/queue';

// ─── Inventory & Orders — core reservation transitions (§7) ──────────────────
// Driver-agnostic: works against any Drizzle Postgres database/transaction, so the
// same code runs in production (node-postgres) and in tests (PGlite). Each function
// owns its transaction boundary per the saga; NO network calls happen inside these
// transactions (HR-4) — Stripe lives in the settlement module.

type AnyDb = PgDatabase<any, any, any>;

const DEFAULT_HOLD_TTL_MS = 10 * 60 * 1000; // 10 minutes (§6, configurable per event)

// §6 RESERVED — the payment-in-flight window. Deliberately longer than the HELD timer so a
// buyer entering card details and the Stripe webhook round-trip cannot have their hold swept
// out from under an in-flight payment. Abandoned reservations are reclaimed by
// releaseAbandonedReservations once this lapses.
const RESERVED_TTL_MS = 20 * 60 * 1000; // 20 minutes

export class InsufficientInventoryError extends Error {
  constructor(public readonly ticketTypeId: string) {
    super(`Insufficient inventory for ticket type ${ticketTypeId}`);
    this.name = 'InsufficientInventoryError';
  }
}

// A paid order whose reserved inventory was already released (e.g. the webhook arrived after
// the payment window lapsed and the reclaim sweeper ran) and can no longer be re-acquired —
// the event is now genuinely sold out. Thrown from markOrderPaid so the webhook tx rolls back
// (Stripe re-delivers) and the F5 reconciliation/refund path resolves it; we NEVER oversell.
export class InventoryUnavailableError extends Error {
  constructor(
    public readonly orderId: string,
    public readonly ticketTypeId: string,
  ) {
    super(`Inventory no longer available to finalize paid order ${orderId} (ticket type ${ticketTypeId})`);
    this.name = 'InventoryUnavailableError';
  }
}

export class HoldExpiredError extends Error {
  constructor(public readonly holdGroupId: string) {
    super(`Hold group ${holdGroupId} is expired or inactive`);
    this.name = 'HoldExpiredError';
  }
}

export interface HoldLine {
  ticketTypeId: string;
  qty: number;
}

export interface Availability {
  total: number;
  sold: number;
  held: number;
  available: number; // total - sold - held (never stored)
}

/**
 * Public availability read seam (HR-2) — lets the discovery context show live "X left" / sold-out
 * without touching ordering's `ticket_inventory` table. Returns a map keyed by ticket type id;
 * a type with no inventory row (unpublished) is simply absent from the map.
 */
export async function getAvailability(
  db: AnyDb,
  ticketTypeIds: string[],
): Promise<Map<string, Availability>> {
  if (ticketTypeIds.length === 0) return new Map();
  const rows = await db
    .select()
    .from(ticketInventory)
    .where(inArray(ticketInventory.ticketTypeId, ticketTypeIds));
  return new Map(
    rows.map((r) => [
      r.ticketTypeId,
      { total: r.total, sold: r.sold, held: r.held, available: r.total - r.sold - r.held },
    ]),
  );
}

/**
 * Phase 1 — AVAILABLE → HELD (§7.3).
 * Atomically holds `qty` of each ticket type in a single transaction. The conditional
 * UPDATE only succeeds while `available (= total - sold - held) >= qty`, so overselling
 * is impossible (INV-1); a 0-row result means insufficient inventory and aborts the tx.
 */
export async function createHoldGroup(
  db: AnyDb,
  params: { eventId: string; lines: HoldLine[]; ttlMs?: number },
): Promise<{ holdGroupId: string; expiresAt: Date }> {
  const ttl = params.ttlMs ?? DEFAULT_HOLD_TTL_MS;
  const expiresAt = new Date(Date.now() + ttl);

  return db.transaction(async (tx) => {
    const [group] = await tx
      .insert(holdGroups)
      .values({ eventId: params.eventId })
      .returning({ id: holdGroups.id });

    for (const line of params.lines) {
      const updated = await tx
        .update(ticketInventory)
        .set({ held: sql`${ticketInventory.held} + ${line.qty}` })
        .where(
          and(
            eq(ticketInventory.ticketTypeId, line.ticketTypeId),
            // available = total - sold - held
            sql`${ticketInventory.total} - ${ticketInventory.sold} - ${ticketInventory.held} >= ${line.qty}`,
          ),
        )
        .returning({ ticketTypeId: ticketInventory.ticketTypeId });

      if (updated.length === 0) {
        throw new InsufficientInventoryError(line.ticketTypeId);
      }

      await tx.insert(holds).values({
        holdGroupId: group.id,
        ticketTypeId: line.ticketTypeId,
        qty: line.qty,
        expiresAt,
      });
    }

    return { holdGroupId: group.id, expiresAt };
  });
}

export interface OrderLine extends HoldLine {
  unitPriceCents: number;
}

/**
 * Phase 2 (DB portion) — HELD → RESERVED (§6, §7.3).
 * Validates the hold group is live, computes amounts SERVER-SIDE (INV-5), writes the
 * order + line items + organizer_earnings (INV-4), and flips the group's holds to RESERVED
 * (extending the timer to the payment window) so the sweeper can't release the inventory
 * while payment is in flight. The Stripe PaymentIntent is created AFTER this commits, in the
 * settlement module (HR-4) — not here.
 *
 * Fee model (ADR-002 example): platform fee is charged ON TOP of face value — the buyer
 * pays face + fee, the organizer's net is the face value.
 */
export async function createOrderForHoldGroup(
  db: AnyDb,
  params: {
    holdGroupId: string;
    buyerId: string;
    organizationId: string;
    eventId: string;
    currency: string;
    idempotencyKey: string;
    feeCents: number;
    discountCents?: number;
    taxCents?: number;
    discountCodeId?: string | null;
    lines: OrderLine[];
    // Optional hook to record a promo-code redemption atomically within the order tx (HR-2: the
    // catalog module supplies this; ordering just runs it). Throwing rolls the whole order back.
    recordRedemption?: (tx: AnyDb, orderId: string) => Promise<void>;
  },
): Promise<{ id: string; amountCents: number }> {
  return db.transaction(async (tx) => {
    const groupHolds = await tx
      .select()
      .from(holds)
      .where(eq(holds.holdGroupId, params.holdGroupId));

    const now = new Date();
    if (
      groupHolds.length === 0 ||
      groupHolds.some((h) => h.status !== 'ACTIVE' || h.expiresAt <= now)
    ) {
      throw new HoldExpiredError(params.holdGroupId);
    }

    const faceCents = params.lines.reduce((sum, l) => sum + l.qty * l.unitPriceCents, 0);
    // Money breakdown (stored, not derived). All parts are server-computed (INV-5); the DB CHECK
    // orders_amount_breakdown guarantees amount = subtotal − discount + tax + fee on write.
    const discountCents = params.discountCents ?? 0;
    const taxCents = params.taxCents ?? 0;
    const amountCents = faceCents - discountCents + taxCents + params.feeCents;

    const [order] = await tx
      .insert(orders)
      .values({
        holdGroupId: params.holdGroupId,
        buyerId: params.buyerId,
        organizationId: params.organizationId,
        eventId: params.eventId,
        status: 'PENDING_PAYMENT',
        subtotalCents: faceCents,
        discountCents,
        taxCents,
        feeCents: params.feeCents,
        amountCents,
        discountCodeId: params.discountCodeId ?? null,
        currency: params.currency,
        idempotencyKey: params.idempotencyKey,
      })
      .returning({ id: orders.id });

    // Record the promo-code redemption atomically with the order (cap guard may throw → rollback).
    if (params.recordRedemption) await params.recordRedemption(tx, order.id);

    // Append-only lifecycle trail (support/debugging).
    await tx
      .insert(orderEvents)
      .values({ orderId: order.id, type: 'created', toStatus: 'PENDING_PAYMENT' });

    for (const line of params.lines) {
      await tx.insert(orderItems).values({
        orderId: order.id,
        ticketTypeId: line.ticketTypeId,
        qty: line.qty,
        unitPriceCents: line.unitPriceCents,
      });
    }

    // INV-4 — recorded on every order regardless of payment model. The organizer's revenue is the
    // post-discount ticket value (they absorb the discount); the platform fee is charged on top, so
    // net == gross. Tax is collected here but is a pass-through the organizer remits (ADR-011).
    const organizerRevenue = faceCents - discountCents;
    await tx.insert(organizerEarnings).values({
      orderId: order.id,
      organizationId: params.organizationId,
      grossCents: organizerRevenue,
      feeCents: params.feeCents,
      netCents: organizerRevenue,
      taxCents,
      currency: params.currency,
    });

    // §6 HELD → RESERVED. The sweeper (releaseExpiredHolds) only releases ACTIVE holds, so
    // flipping to RESERVED — and extending the timer to the payment window — stops an
    // in-flight payment's inventory from being swept (which would otherwise wedge the webhook
    // finalize on the no-oversell CHECK). releaseAbandonedReservations reclaims it later if
    // the payment never completes.
    await tx
      .update(holds)
      .set({ status: 'RESERVED', expiresAt: new Date(now.getTime() + RESERVED_TTL_MS) })
      .where(eq(holds.holdGroupId, params.holdGroupId));

    return { id: order.id, amountCents };
  });
}

export interface PaymentResult {
  paymentIntentId: string;
  amountCents?: number; // actuals from the provider; falls back to the order amount
}

/**
 * Phase 3 (DB portion) — RESERVED → SOLD (§7.3), driven by the Stripe webhook (HR-5).
 * Idempotent: the status-guarded UPDATE only transitions PENDING_PAYMENT → PAID once, so
 * duplicate/retried webhooks are safe (F5/F6). In ONE transaction this:
 *   1. claims the order (PENDING_PAYMENT → PAID),
 *   2. moves inventory held → sold and marks the holds/group CONVERTED,
 *   3. records the SUCCEEDED `payments` row (the money actually moved — gap 4),
 *   4. enqueues issue-tickets via the transactional outbox (HR-6); that worker chains
 *      send-confirmation after the tickets exist,
 * so a paid order can never be left without its inventory move, its payment record, or its
 * follow-up work — and none of it is visible until commit.
 */
export async function markOrderPaid(
  db: AnyDb,
  params: { orderId: string; payment: PaymentResult },
): Promise<{ alreadyFinalized: boolean }> {
  const { orderId, payment } = params;
  return db.transaction(async (tx) => {
    const claimed = await tx
      .update(orders)
      .set({ status: 'PAID' })
      .where(and(eq(orders.id, orderId), eq(orders.status, 'PENDING_PAYMENT')))
      .returning({
        id: orders.id,
        holdGroupId: orders.holdGroupId,
        amountCents: orders.amountCents,
        currency: orders.currency,
      });

    if (claimed.length === 0) {
      return { alreadyFinalized: true }; // already paid / not pending — idempotent no-op
    }
    const order = claimed[0];

    // Finalize off the HOLDS (which carry the reservation status), not the order items, so we
    // can tell whether each line's inventory is still reserved or was already released.
    const groupHolds = await tx
      .select({ ticketTypeId: holds.ticketTypeId, qty: holds.qty, status: holds.status })
      .from(holds)
      .where(eq(holds.holdGroupId, order.holdGroupId));

    for (const h of groupHolds) {
      if (h.status === 'RESERVED' || h.status === 'ACTIVE') {
        // Normal path — the reservation still holds the inventory; convert held → sold.
        await tx
          .update(ticketInventory)
          .set({
            held: sql`${ticketInventory.held} - ${h.qty}`,
            sold: sql`${ticketInventory.sold} + ${h.qty}`,
          })
          .where(eq(ticketInventory.ticketTypeId, h.ticketTypeId));
      } else {
        // Backstop (F5): the reservation was already released — e.g. the webhook was delayed
        // past the payment window and releaseAbandonedReservations ran. Blindly doing
        // `held -= qty` here would drive held negative and violate the CHECK, wedging the
        // webhook forever. Re-acquire from current availability instead; the guard keeps this
        // oversell-proof (0 rows ⇒ genuinely sold out).
        const reacquired = await tx
          .update(ticketInventory)
          .set({ sold: sql`${ticketInventory.sold} + ${h.qty}` })
          .where(
            and(
              eq(ticketInventory.ticketTypeId, h.ticketTypeId),
              sql`${ticketInventory.total} - ${ticketInventory.sold} - ${ticketInventory.held} >= ${h.qty}`,
            ),
          )
          .returning({ ticketTypeId: ticketInventory.ticketTypeId });

        if (reacquired.length === 0) {
          // Buyer paid but we can no longer fulfill. Roll back so Stripe re-delivers and the
          // F5 reconciliation/refund path (Phase 5) resolves it — never silently oversell.
          throw new InventoryUnavailableError(orderId, h.ticketTypeId);
        }
      }
    }

    await tx
      .update(holds)
      .set({ status: 'CONVERTED' })
      .where(eq(holds.holdGroupId, order.holdGroupId));
    await tx
      .update(holdGroups)
      .set({ status: 'CONVERTED' })
      .where(eq(holdGroups.id, order.holdGroupId));

    // Record the charge (gap 4). onConflictDoNothing on the unique payment-intent index
    // keeps this safe if a prior partial attempt already wrote it.
    await tx
      .insert(payments)
      .values({
        orderId,
        provider: 'STRIPE_CONNECT',
        providerPaymentIntentId: payment.paymentIntentId,
        status: 'SUCCEEDED',
        amountCents: payment.amountCents ?? order.amountCents,
        currency: order.currency,
      })
      .onConflictDoNothing({ target: payments.providerPaymentIntentId });

    await tx.insert(orderEvents).values({
      orderId,
      type: 'paid',
      fromStatus: 'PENDING_PAYMENT',
      toStatus: 'PAID',
      metadata: { paymentIntentId: payment.paymentIntentId },
    });

    // HR-6 — enqueued transactionally with the PAID write. issue-tickets in turn enqueues
    // send-confirmation once tickets are committed (so the confirmation email always contains
    // them), rather than racing it here as a sibling job. Never issue tickets before this.
    await enqueueInTx(tx, JOB.ISSUE_TICKETS, { orderId });

    return { alreadyFinalized: false };
  });
}

/**
 * F4 — card declined (`payment_intent.payment_failed`). Order → PAYMENT_FAILED, status-guarded
 * so it's idempotent. The hold is deliberately KEPT (not released) so the buyer can retry with
 * another card within the payment window; releaseAbandonedReservations reclaims the still-RESERVED
 * hold once that window lapses if they don't.
 */
export async function markOrderPaymentFailed(
  db: AnyDb,
  params: { orderId: string; payment: PaymentResult },
): Promise<{ changed: boolean }> {
  const { orderId, payment } = params;
  return db.transaction(async (tx) => {
    const claimed = await tx
      .update(orders)
      .set({ status: 'PAYMENT_FAILED' })
      .where(and(eq(orders.id, orderId), eq(orders.status, 'PENDING_PAYMENT')))
      .returning({ id: orders.id, amountCents: orders.amountCents, currency: orders.currency });

    if (claimed.length === 0) return { changed: false };
    const order = claimed[0];

    await tx
      .insert(payments)
      .values({
        orderId,
        provider: 'STRIPE_CONNECT',
        providerPaymentIntentId: payment.paymentIntentId,
        status: 'FAILED',
        amountCents: payment.amountCents ?? order.amountCents,
        currency: order.currency,
      })
      .onConflictDoNothing({ target: payments.providerPaymentIntentId });

    await tx.insert(orderEvents).values({
      orderId,
      type: 'payment_failed',
      fromStatus: 'PENDING_PAYMENT',
      toStatus: 'PAYMENT_FAILED',
      metadata: { paymentIntentId: payment.paymentIntentId },
    });

    return { changed: true };
  });
}

/**
 * Sweeper (§7.5) — release expired holds back to AVAILABLE.
 * The status flip ACTIVE → EXPIRED happens in the same UPDATE that selects the rows, so
 * each hold is released at most once even if the sweeper runs concurrently.
 */
export async function releaseExpiredHolds(
  db: AnyDb,
  now: Date = new Date(),
): Promise<{ released: number }> {
  return db.transaction(async (tx) => {
    const expired = await tx
      .update(holds)
      .set({ status: 'EXPIRED' })
      .where(and(eq(holds.status, 'ACTIVE'), lt(holds.expiresAt, now)))
      .returning({ ticketTypeId: holds.ticketTypeId, qty: holds.qty });

    for (const hold of expired) {
      await tx
        .update(ticketInventory)
        .set({ held: sql`${ticketInventory.held} - ${hold.qty}` })
        .where(eq(ticketInventory.ticketTypeId, hold.ticketTypeId));
    }

    return { released: expired.length };
  });
}

/**
 * Reserved-hold reclaim (§6, F2/F8) — the companion sweeper to releaseExpiredHolds.
 * The regular sweeper only releases ACTIVE holds, so a hold flipped to RESERVED at order
 * creation is protected while payment is in flight. This reclaims RESERVED holds whose
 * (extended) payment window has lapsed AND whose order never reached PAID — abandoned card
 * entry, or a PAYMENT_FAILED order the buyer never retried — returning inventory to AVAILABLE.
 * Race-safe against a concurrent markOrderPaid: the status guard (RESERVED → EXPIRED, in the
 * row-locking UPDATE) plus the not-PAID EXISTS mean a hold the payment just converted won't
 * match, and a freak late success after release is caught by markOrderPaid's re-acquire backstop.
 */
export async function releaseAbandonedReservations(
  db: AnyDb,
  now: Date = new Date(),
): Promise<{ released: number }> {
  return db.transaction(async (tx) => {
    const released = await tx
      .update(holds)
      .set({ status: 'EXPIRED' })
      .where(
        and(
          eq(holds.status, 'RESERVED'),
          lt(holds.expiresAt, now),
          sql`EXISTS (SELECT 1 FROM ${orders} WHERE ${orders.holdGroupId} = ${holds.holdGroupId} AND ${orders.status} <> 'PAID')`,
        ),
      )
      .returning({ ticketTypeId: holds.ticketTypeId, qty: holds.qty });

    for (const hold of released) {
      await tx
        .update(ticketInventory)
        .set({ held: sql`${ticketInventory.held} - ${hold.qty}` })
        .where(eq(ticketInventory.ticketTypeId, hold.ticketTypeId));
    }

    return { released: released.length };
  });
}
