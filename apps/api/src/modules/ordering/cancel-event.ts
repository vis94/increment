import { and, eq, inArray } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { orders } from '../../db/schema/ordering';
import type { SettlementProvider } from '../settlement/settlement-provider';
import { RefundService } from '../settlement/refund.service';
import { OrderRefundService } from './refund.service';

type AnyDb = PgDatabase<any, any, any>;

// Bulk buyer refunds for a cancelled event (Phase 5, F10 — driven by the cancel-event-refunds job).
// Fully refunds every still-refundable order of the event by reusing the per-order refund path, so
// each one reverses the charge, transitions the order → REFUNDED, audits (INV-9), and enqueues
// ticket revocation. Idempotent across pg-boss retries: it re-queries only PAID/PARTIALLY_REFUNDED
// orders and the Stripe idempotency key prevents a double refund, so already-refunded orders are
// skipped on a re-run. (Inventory is intentionally NOT restocked — the event is dead.)
export async function refundCancelledEventOrders(
  db: AnyDb,
  settlement: SettlementProvider,
  params: { eventId: string; organizationId: string; actorUserId: string },
): Promise<{ refunded: number }> {
  const orchestrator = new OrderRefundService(db, new RefundService(db, settlement));

  const refundable = await db
    .select({ id: orders.id })
    .from(orders)
    .where(and(eq(orders.eventId, params.eventId), inArray(orders.status, ['PAID', 'PARTIALLY_REFUNDED'])));

  let refunded = 0;
  for (const o of refundable) {
    await orchestrator.refundOrder({
      orgId: params.organizationId,
      orderId: o.id,
      actorUserId: params.actorUserId,
      reason: 'event_cancelled',
    });
    refunded++;
  }
  return { refunded };
}
