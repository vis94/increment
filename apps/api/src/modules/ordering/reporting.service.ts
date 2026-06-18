import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { DB } from '../../db/db.module';
import { orders } from '../../db/schema/ordering';
import { getUsersByIds } from '../identity/org.service';
import { RefundService } from '../settlement/refund.service';

type AnyDb = PgDatabase<any, any, any>;

// "Ever sold" statuses — what counts toward sales/earnings (a refunded order was still a sale).
const SOLD_STATUSES: ('PAID' | 'PARTIALLY_REFUNDED' | 'REFUNDED')[] = ['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'];

export interface SalesReport {
  ordersCount: number;
  grossSalesCents: number; // face value sold (Σ subtotal)
  discountsCents: number;
  taxCollectedCents: number; // ADR-011 sales-tax-collected report
  platformFeesCents: number;
  totalChargedCents: number; // what buyers paid (Σ amount)
  refundedCents: number;
  netCollectedCents: number; // totalCharged − refunded
}

export interface OrderRow {
  id: string;
  eventId: string;
  status: string;
  amountCents: number;
  refundedCents: number;
  refundable: boolean;
  buyerEmail: string | null;
  createdAt: string | null;
}

// Organizer reporting (Phase 5). Ordering owns `orders` (the full money breakdown + eventId), so it
// computes the report here; refunded totals come from settlement via a method (HR-2) and buyer
// emails from identity's read seam. Org-scoped (INV-3); optional per-event filter.
@Injectable()
export class OrderReportingService {
  constructor(
    @Inject(DB) private readonly db: AnyDb,
    private readonly settlementRefunds: RefundService,
  ) {}

  private scope(orgId: string, eventId?: string) {
    const conds = [eq(orders.organizationId, orgId), inArray(orders.status, SOLD_STATUSES)];
    if (eventId) conds.push(eq(orders.eventId, eventId));
    return and(...conds);
  }

  async salesReport(orgId: string, opts: { eventId?: string } = {}): Promise<SalesReport> {
    const rows = await this.db
      .select({
        id: orders.id,
        subtotalCents: orders.subtotalCents,
        discountCents: orders.discountCents,
        taxCents: orders.taxCents,
        feeCents: orders.feeCents,
        amountCents: orders.amountCents,
      })
      .from(orders)
      .where(this.scope(orgId, opts.eventId));

    const refundMap = await this.settlementRefunds.refundedTotalsForOrders(rows.map((r) => r.id));
    const refundedCents = Object.values(refundMap).reduce((a, b) => a + b, 0);
    const sum = (k: 'subtotalCents' | 'discountCents' | 'taxCents' | 'feeCents' | 'amountCents') =>
      rows.reduce((a, r) => a + r[k], 0);
    const totalChargedCents = sum('amountCents');

    return {
      ordersCount: rows.length,
      grossSalesCents: sum('subtotalCents'),
      discountsCents: sum('discountCents'),
      taxCollectedCents: sum('taxCents'),
      platformFeesCents: sum('feeCents'),
      totalChargedCents,
      refundedCents,
      netCollectedCents: totalChargedCents - refundedCents,
    };
  }

  async listOrders(orgId: string, opts: { eventId?: string } = {}): Promise<OrderRow[]> {
    const rows = await this.db
      .select({
        id: orders.id,
        eventId: orders.eventId,
        buyerId: orders.buyerId,
        status: orders.status,
        amountCents: orders.amountCents,
        createdAt: orders.createdAt,
      })
      .from(orders)
      .where(this.scope(orgId, opts.eventId))
      .orderBy(desc(orders.createdAt))
      .limit(200);

    const refundMap = await this.settlementRefunds.refundedTotalsForOrders(rows.map((r) => r.id));
    const emails = await getUsersByIds(this.db, [...new Set(rows.map((r) => r.buyerId))]);
    const emailById = new Map(emails.map((u) => [u.id, u.email]));

    return rows.map((r) => ({
      id: r.id,
      eventId: r.eventId,
      status: r.status,
      amountCents: r.amountCents,
      refundedCents: refundMap[r.id] ?? 0,
      refundable: r.status === 'PAID' || r.status === 'PARTIALLY_REFUNDED',
      buyerEmail: emailById.get(r.buyerId) ?? null,
      createdAt: r.createdAt ? new Date(r.createdAt).toISOString() : null,
    }));
  }
}
