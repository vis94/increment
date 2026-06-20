import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gte, inArray } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { DB } from '../../db/db.module';
import { orderItems, orders } from '../../db/schema/ordering';
import { findUserByEmail, getUsersByIds } from '../identity/org.service';
import { RefundService } from '../settlement/refund.service';

type AnyDb = PgDatabase<any, any, any>;

// A uuid-shaped string ⇒ treat a support query as an order id; otherwise as a buyer email.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

// One order's full money breakdown + line items for the organizer order-detail drawer (org-scoped).
export interface OrderDetailItem {
  id: string;
  qty: number;
  unitPriceCents: number;
  taxCents: number;
}

export interface OrderDetail {
  id: string;
  eventId: string;
  buyerEmail: string | null;
  status: string;
  currency: string;
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  feeCents: number;
  amountCents: number;
  refundedCents: number;
  refundable: boolean;
  createdAt: string | null;
  items: OrderDetailItem[];
}

// One day of the sales time-series (Tier-1 "Pulse" reporting). Buckets are UTC days; gross is face
// value (Σ subtotal). Empty days are filled with zeros so the chart has a continuous x-axis.
export interface SalesTimePoint {
  date: string; // YYYY-MM-DD (UTC)
  grossCents: number;
  orders: number;
  tickets: number;
}

// Per-ticket-type sold qty + gross (ordering-owned: order_items). The web joins the NAME + capacity
// from the event detail it already loads (HR-2: ticket-type names live in catalog, not here).
export interface TicketTypeSales {
  ticketTypeId: string;
  soldQty: number;
  grossCents: number;
}

// Cross-tenant order view for the support surface (carries organizationId so support knows which
// org an order belongs to). Includes the full money breakdown for the detail view.
export interface SupportOrderRow {
  id: string;
  organizationId: string;
  eventId: string;
  buyerId: string;
  buyerEmail: string | null;
  status: string;
  currency: string;
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  feeCents: number;
  amountCents: number;
  refundedCents: number;
  refundable: boolean;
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

  // One order's full money breakdown + line items, org-scoped (INV-3 — 404 if it isn't this org's
  // order). Powers the organizer order-detail drawer. Line items carry qty/unit/tax only: the
  // ticket-type NAME lives in catalog and ordering must not read another module's tables (HR-2),
  // so the UI labels lines positionally; name enrichment via the catalog seam is a later follow-up.
  async getOrderDetail(orgId: string, orderId: string): Promise<OrderDetail | null> {
    const [row] = await this.db
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.organizationId, orgId)))
      .limit(1);
    if (!row) return null;

    const items = await this.db
      .select({ id: orderItems.id, qty: orderItems.qty, unitPriceCents: orderItems.unitPriceCents, taxCents: orderItems.taxCents })
      .from(orderItems)
      .where(eq(orderItems.orderId, orderId));

    const refundMap = await this.settlementRefunds.refundedTotalsForOrders([row.id]);
    const email = (await getUsersByIds(this.db, [row.buyerId]))[0]?.email ?? null;

    return {
      id: row.id,
      eventId: row.eventId,
      buyerEmail: email,
      status: row.status,
      currency: row.currency,
      subtotalCents: row.subtotalCents,
      discountCents: row.discountCents,
      taxCents: row.taxCents,
      feeCents: row.feeCents,
      amountCents: row.amountCents,
      refundedCents: refundMap[row.id] ?? 0,
      refundable: row.status === 'PAID' || row.status === 'PARTIALLY_REFUNDED',
      createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : null,
      items: items.map((it) => ({ id: it.id, qty: it.qty, unitPriceCents: it.unitPriceCents, taxCents: it.taxCents })),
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

  // Daily sales time-series over the last `days` (default 30, capped 365). Org-scoped, optional
  // per-event. Bucketing is done in JS (org-scale data; avoids SQL-dialect date_trunc differences
  // between server Postgres and PGlite). Empty days are zero-filled for a continuous chart.
  async getTimeSeries(
    orgId: string,
    opts: { eventId?: string; days?: number } = {},
  ): Promise<SalesTimePoint[]> {
    const days = Math.min(Math.max(opts.days ?? 30, 1), 365);
    const start = new Date(Date.now() - (days - 1) * 86_400_000);
    start.setUTCHours(0, 0, 0, 0);

    const rows = await this.db
      .select({ id: orders.id, subtotalCents: orders.subtotalCents, createdAt: orders.createdAt })
      .from(orders)
      .where(and(this.scope(orgId, opts.eventId)!, gte(orders.createdAt, start)));

    const qtyByOrder = new Map<string, number>();
    if (rows.length) {
      const items = await this.db
        .select({ orderId: orderItems.orderId, qty: orderItems.qty })
        .from(orderItems)
        .where(inArray(orderItems.orderId, rows.map((r) => r.id)));
      for (const it of items) qtyByOrder.set(it.orderId, (qtyByOrder.get(it.orderId) ?? 0) + it.qty);
    }

    // Seed every day in the window with zeros, then accumulate.
    const bucket = new Map<string, SalesTimePoint>();
    for (let i = 0; i < days; i++) {
      const d = new Date(start.getTime() + i * 86_400_000);
      const key = d.toISOString().slice(0, 10);
      bucket.set(key, { date: key, grossCents: 0, orders: 0, tickets: 0 });
    }
    for (const r of rows) {
      if (!r.createdAt) continue;
      const key = new Date(r.createdAt).toISOString().slice(0, 10);
      const p = bucket.get(key);
      if (!p) continue; // outside the window (shouldn't happen given the gte filter)
      p.grossCents += r.subtotalCents;
      p.orders += 1;
      p.tickets += qtyByOrder.get(r.id) ?? 0;
    }
    return [...bucket.values()];
  }

  // Sold qty + gross per ticket type for one event (Σ over order_items of sold orders). Org-scoped.
  async getTicketTypeSales(orgId: string, opts: { eventId?: string } = {}): Promise<TicketTypeSales[]> {
    const orderRows = await this.db
      .select({ id: orders.id })
      .from(orders)
      .where(this.scope(orgId, opts.eventId));
    if (orderRows.length === 0) return [];

    const items = await this.db
      .select({ ticketTypeId: orderItems.ticketTypeId, qty: orderItems.qty, unitPriceCents: orderItems.unitPriceCents })
      .from(orderItems)
      .where(inArray(orderItems.orderId, orderRows.map((r) => r.id)));

    const byType = new Map<string, TicketTypeSales>();
    for (const it of items) {
      const t = byType.get(it.ticketTypeId) ?? { ticketTypeId: it.ticketTypeId, soldQty: 0, grossCents: 0 };
      t.soldQty += it.qty;
      t.grossCents += it.qty * it.unitPriceCents;
      byType.set(it.ticketTypeId, t);
    }
    return [...byType.values()];
  }

  // ── Support surface (Phase 6, cross-tenant) ────────────────────────────────────────────────
  // Ordering owns `orders`, so the cross-tenant support lookup lives here (HR-2); the support
  // module calls it. Authorization is the support permission at the controller (NOT org scope),
  // so these intentionally span tenants. Each row carries organizationId.

  private async toSupportRows(
    rows: (typeof orders.$inferSelect)[],
  ): Promise<SupportOrderRow[]> {
    if (rows.length === 0) return [];
    const refundMap = await this.settlementRefunds.refundedTotalsForOrders(rows.map((r) => r.id));
    const emails = await getUsersByIds(this.db, [...new Set(rows.map((r) => r.buyerId))]);
    const emailById = new Map(emails.map((u) => [u.id, u.email]));
    return rows.map((r) => ({
      id: r.id,
      organizationId: r.organizationId,
      eventId: r.eventId,
      buyerId: r.buyerId,
      buyerEmail: emailById.get(r.buyerId) ?? null,
      status: r.status,
      currency: r.currency,
      subtotalCents: r.subtotalCents,
      discountCents: r.discountCents,
      taxCents: r.taxCents,
      feeCents: r.feeCents,
      amountCents: r.amountCents,
      refundedCents: refundMap[r.id] ?? 0,
      refundable: r.status === 'PAID' || r.status === 'PARTIALLY_REFUNDED',
      createdAt: r.createdAt ? new Date(r.createdAt).toISOString() : null,
    }));
  }

  // Find orders by a support query: an order id (uuid) or a buyer email. Cross-tenant.
  async supportFindOrders(query: string): Promise<SupportOrderRow[]> {
    const q = query?.trim();
    if (!q) return [];
    if (UUID_RE.test(q)) {
      const rows = await this.db.select().from(orders).where(eq(orders.id, q)).limit(1);
      return this.toSupportRows(rows);
    }
    const user = await findUserByEmail(this.db, q);
    if (!user) return [];
    const rows = await this.db
      .select()
      .from(orders)
      .where(eq(orders.buyerId, user.id))
      .orderBy(desc(orders.createdAt))
      .limit(200);
    return this.toSupportRows(rows);
  }

  async supportGetOrder(orderId: string): Promise<SupportOrderRow | null> {
    const rows = await this.db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    const [row] = await this.toSupportRows(rows);
    return row ?? null;
  }

  // Orders for one buyer (the "view as" account read). Cross-tenant.
  async supportOrdersForUser(userId: string): Promise<SupportOrderRow[]> {
    const rows = await this.db
      .select()
      .from(orders)
      .where(eq(orders.buyerId, userId))
      .orderBy(desc(orders.createdAt))
      .limit(200);
    return this.toSupportRows(rows);
  }
}
