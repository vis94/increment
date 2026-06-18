import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { DB } from '../../db/db.module';
import { payments, refunds } from '../../db/schema/settlement';
import { SETTLEMENT_PROVIDER, type SettlementProvider } from './settlement-provider';

type AnyDb = PgDatabase<any, any, any>;

// Settlement-owned refund bookkeeping (F10). Owns the Stripe refund call (HR-1) and the
// payments/refunds tables (HR-2); ordering drives the order-status transition off the totals
// returned here. Refund amounts are server-computed (INV-5) and capped at the un-refunded balance.
export interface RefundTotals {
  refundId: string;
  status: 'PENDING' | 'SUCCEEDED' | 'FAILED';
  amountCents: number; // this refund
  paymentAmountCents: number; // the original charge
  totalRefundedCents: number; // cumulative across all refunds on this payment
}

@Injectable()
export class RefundService {
  constructor(
    @Inject(DB) private readonly db: AnyDb,
    @Inject(SETTLEMENT_PROVIDER) private readonly settlement: SettlementProvider,
  ) {}

  // Sum of all non-failed refund rows for a payment (what's already been given back).
  private async refundedSoFar(db: AnyDb, paymentId: string): Promise<number> {
    const rows = await db
      .select({ amountCents: refunds.amountCents, status: refunds.status })
      .from(refunds)
      .where(eq(refunds.paymentId, paymentId));
    return rows.filter((r) => r.status !== 'FAILED').reduce((sum, r) => sum + r.amountCents, 0);
  }

  // Issue a refund for an order. `amountCents` omitted ⇒ refund the full remaining balance.
  // Stripe call happens OUTSIDE any DB tx (HR-4); the refund row is written after.
  async refundForOrder(input: {
    orderId: string;
    amountCents?: number;
    reason?: string;
    initiatedByUserId?: string | null;
  }): Promise<RefundTotals> {
    const [payment] = await this.db.select().from(payments).where(eq(payments.orderId, input.orderId));
    if (!payment) throw new NotFoundException('no payment for order');
    if (payment.status !== 'SUCCEEDED') throw new BadRequestException('payment is not refundable');
    if (!payment.providerPaymentIntentId) throw new BadRequestException('payment has no provider reference');

    const already = await this.refundedSoFar(this.db, payment.id);
    const remaining = payment.amountCents - already;
    const amount = input.amountCents ?? remaining;
    if (amount <= 0) throw new BadRequestException('refund amount must be positive');
    if (amount > remaining) throw new BadRequestException('refund exceeds the remaining refundable amount');

    const result = await this.settlement.issueRefund({
      orderId: input.orderId,
      paymentIntentId: payment.providerPaymentIntentId,
      amountCents: amount,
      reason: input.reason,
    });

    await this.db.insert(refunds).values({
      paymentId: payment.id,
      providerRefundId: result.refundId,
      amountCents: result.amountCents,
      status: result.status,
      reason: input.reason,
      initiatedByUserId: input.initiatedByUserId ?? null,
    });

    return {
      refundId: result.refundId,
      status: result.status,
      amountCents: result.amountCents,
      paymentAmountCents: payment.amountCents,
      totalRefundedCents: already + result.amountCents,
    };
  }

  // Refunded total (non-failed) per order, for a set of orders. Reporting reads this through the
  // service rather than the refunds/payments tables directly (HR-2) — ordering passes the order ids
  // it's reporting on and gets back orderId → refundedCents.
  async refundedTotalsForOrders(orderIds: string[]): Promise<Record<string, number>> {
    if (orderIds.length === 0) return {};
    const rows = await this.db
      .select({ orderId: payments.orderId, amountCents: refunds.amountCents, status: refunds.status })
      .from(refunds)
      .innerJoin(payments, eq(refunds.paymentId, payments.id))
      .where(inArray(payments.orderId, orderIds));
    const out: Record<string, number> = {};
    for (const r of rows) if (r.status !== 'FAILED') out[r.orderId] = (out[r.orderId] ?? 0) + r.amountCents;
    return out;
  }

  // Webhook reconcile (charge.refunded) — DB-only, runs in the CALLER's tx so it's part of the
  // exactly-once webhook transaction. `amountRefundedCents` is Stripe's authoritative cumulative
  // total. Records a refund row for an as-yet-unseen refund id (e.g. issued from the Stripe
  // dashboard) and confirms any pending rows. Returns null if we don't have the payment.
  async reconcileFromCharge(
    tx: AnyDb,
    input: { paymentIntentId: string; amountRefundedCents: number; refundId?: string },
  ): Promise<{ paymentAmountCents: number; totalRefundedCents: number } | null> {
    const [payment] = await tx
      .select()
      .from(payments)
      .where(eq(payments.providerPaymentIntentId, input.paymentIntentId));
    if (!payment) return null;

    if (input.refundId) {
      const [existing] = await tx
        .select({ id: refunds.id })
        .from(refunds)
        .where(and(eq(refunds.paymentId, payment.id), eq(refunds.providerRefundId, input.refundId)));
      if (existing) {
        await tx.update(refunds).set({ status: 'SUCCEEDED' }).where(eq(refunds.id, existing.id));
      } else {
        // Unseen refund (dashboard-issued): book the delta so our rows sum to Stripe's cumulative.
        const recorded = await this.refundedSoFar(tx, payment.id);
        const delta = input.amountRefundedCents - recorded;
        if (delta > 0) {
          await tx.insert(refunds).values({
            paymentId: payment.id,
            providerRefundId: input.refundId,
            amountCents: delta,
            status: 'SUCCEEDED',
            reason: 'stripe_dashboard',
          });
        }
      }
    }

    return { paymentAmountCents: payment.amountCents, totalRefundedCents: input.amountRefundedCents };
  }
}
