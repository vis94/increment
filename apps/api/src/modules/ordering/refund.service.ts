import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { DB } from '../../db/db.module';
import { orders, orderEvents } from '../../db/schema/ordering';
import { processedWebhookEvents } from '../../db/schema/settlement';
import { recordAudit } from '../../shared/audit';
import { enqueueInTx } from '../../shared/queue/outbox';
import { JOB } from '../../shared/queue/queue';
import { RefundService as SettlementRefundService, type RefundTotals } from '../settlement/refund.service';
import type { SettlementEvent } from '../settlement/settlement-provider';

type AnyDb = PgDatabase<any, any, any>;

// Refund orchestration (F10). Ordering owns the order lifecycle (PAID → REFUNDED / PARTIALLY_REFUNDED)
// and the audit trail (INV-9); the money movement + refund bookkeeping is delegated to settlement's
// RefundService (HR-2). Two entry points — the organizer-initiated sync path and the charge.refunded
// webhook reconcile — share applyRefundState, kept idempotent so they converge (F5/F6).
@Injectable()
export class OrderRefundService {
  constructor(
    @Inject(DB) private readonly db: AnyDb,
    private readonly settlementRefunds: SettlementRefundService,
  ) {}

  async refundOrder(input: {
    orgId: string;
    orderId: string;
    amountCents?: number;
    reason?: string;
    actorUserId: string;
    ip?: string | null;
  }): Promise<{ refundId: string; status: string; amountCents: number; orderStatus: string }> {
    // Ownership (INV-3) + refundability. The permission guard already proved refund:issue in orgId.
    const [order] = await this.db
      .select({ id: orders.id, organizationId: orders.organizationId, status: orders.status })
      .from(orders)
      .where(eq(orders.id, input.orderId));
    if (!order || order.organizationId !== input.orgId) throw new NotFoundException('order not found');
    if (order.status !== 'PAID' && order.status !== 'PARTIALLY_REFUNDED') {
      throw new BadRequestException(`order is not refundable (status ${order.status})`);
    }

    // Money first (Stripe + refund row), OUTSIDE any tx (HR-4). A crash before the order
    // transition is reconciled by the charge.refunded webhook (F5).
    const totals = await this.settlementRefunds.refundForOrder({
      orderId: input.orderId,
      amountCents: input.amountCents,
      reason: input.reason,
      initiatedByUserId: input.actorUserId,
    });

    const orderStatus = await this.db.transaction((tx) =>
      this.applyRefundState(tx, {
        orderId: input.orderId,
        organizationId: input.orgId,
        totals,
        actorUserId: input.actorUserId,
        reason: input.reason,
        ip: input.ip ?? null,
      }),
    );

    return { refundId: totals.refundId, status: totals.status, amountCents: totals.amountCents, orderStatus };
  }

  // Idempotent order-state transition, run in the caller's tx. Returns the resulting status; a no-op
  // (returns current status) when the order isn't refundable — e.g. a webhook for an already-REFUNDED
  // order. Records the lifecycle event + audit row and, on a FULL refund, enqueues ticket revocation.
  async applyRefundState(
    tx: AnyDb,
    input: {
      orderId: string;
      organizationId: string;
      totals: Pick<RefundTotals, 'paymentAmountCents' | 'totalRefundedCents'> & {
        refundId?: string;
        amountCents?: number;
      };
      actorUserId: string | null;
      reason?: string;
      ip?: string | null;
    },
  ): Promise<string> {
    const [cur] = await tx.select({ status: orders.status }).from(orders).where(eq(orders.id, input.orderId));
    if (!cur) return 'NOT_FOUND';
    if (cur.status !== 'PAID' && cur.status !== 'PARTIALLY_REFUNDED') return cur.status; // no-op (idempotent)

    const target =
      input.totals.totalRefundedCents >= input.totals.paymentAmountCents ? 'REFUNDED' : 'PARTIALLY_REFUNDED';

    await tx
      .update(orders)
      .set({ status: target })
      .where(and(eq(orders.id, input.orderId), eq(orders.status, cur.status)));

    await tx.insert(orderEvents).values({
      orderId: input.orderId,
      type: 'refunded',
      fromStatus: cur.status,
      toStatus: target,
      actorUserId: input.actorUserId,
      metadata: {
        refundId: input.totals.refundId,
        amountCents: input.totals.amountCents,
        totalRefundedCents: input.totals.totalRefundedCents,
        reason: input.reason,
      },
    });

    // First privileged money action to hit the append-only audit log (INV-9).
    await recordAudit(tx, {
      action: 'refund.issue',
      actorUserId: input.actorUserId,
      actorType: input.actorUserId ? 'USER' : 'SYSTEM',
      targetType: 'order',
      targetId: input.orderId,
      organizationId: input.organizationId,
      metadata: {
        refundId: input.totals.refundId,
        amountCents: input.totals.amountCents,
        totalRefundedCents: input.totals.totalRefundedCents,
        paymentAmountCents: input.totals.paymentAmountCents,
        reason: input.reason,
      },
      ip: input.ip ?? null,
    });

    // Full refund ⇒ the buyer no longer holds valid tickets; revoke them (HR-6 transactional enqueue,
    // so it commits with the REFUNDED write). Partial refunds leave tickets valid.
    if (target === 'REFUNDED') {
      await enqueueInTx(tx, JOB.REVOKE_TICKETS, {
        orderId: input.orderId,
        organizationId: input.organizationId,
      });
    }
    return target;
  }

  // charge.refunded webhook — DB-only reconcile, so dedup + settlement reconcile + order transition
  // run in ONE tx (exactly-once, F6). Also handles refunds issued from the Stripe dashboard.
  async handleChargeRefunded(evt: SettlementEvent): Promise<{ status: 'applied' | 'duplicate' | 'ignored' }> {
    return this.db.transaction(async (tx) => {
      const inserted = await tx
        .insert(processedWebhookEvents)
        .values({ eventId: evt.id, type: evt.rawType })
        .onConflictDoNothing()
        .returning({ eventId: processedWebhookEvents.eventId });
      if (inserted.length === 0) return { status: 'duplicate' };

      if (!evt.paymentIntentId || !evt.refund) return { status: 'ignored' };

      const [order] = await tx
        .select({ id: orders.id, organizationId: orders.organizationId })
        .from(orders)
        .where(eq(orders.paymentIntentId, evt.paymentIntentId));
      if (!order) return { status: 'ignored' };

      const totals = await this.settlementRefunds.reconcileFromCharge(tx, {
        paymentIntentId: evt.paymentIntentId,
        amountRefundedCents: evt.refund.amountRefundedCents,
        refundId: evt.refund.refundId,
      });
      if (!totals) return { status: 'ignored' };

      await this.applyRefundState(tx, {
        orderId: order.id,
        organizationId: order.organizationId,
        totals: { ...totals, refundId: evt.refund.refundId, amountCents: evt.refund.amountRefundedCents },
        actorUserId: null,
        reason: 'stripe_webhook',
      });
      return { status: 'applied' };
    });
  }
}
