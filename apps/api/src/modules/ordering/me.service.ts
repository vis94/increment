import { Inject, Injectable } from '@nestjs/common';
import { desc, eq } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { DB } from '../../db/db.module';
import { orders } from '../../db/schema/ordering';
import { CATALOG_PROVIDER, type CatalogProvider } from '../catalog/catalog-provider';
import { RefundService } from '../settlement/refund.service';

type AnyDb = PgDatabase<any, any, any>;

// Only completed purchases are worth showing in an attendee's history (abandoned/expired carts
// aren't). A refunded order was still a purchase, so it stays visible.
const PURCHASE_STATUSES: ('PAID' | 'PARTIALLY_REFUNDED' | 'REFUNDED')[] = [
  'PAID',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
];

export interface MyOrder {
  id: string;
  eventId: string;
  eventTitle: string | null;
  eventStartsAt: string | null;
  status: string;
  currency: string;
  subtotalCents: number;
  taxCents: number;
  feeCents: number;
  amountCents: number;
  refundedCents: number;
  createdAt: string | null;
}

// Buyer self-service (Phase 6, §4.2/INV-7). The registered attendee's own purchase history —
// scoped to the authenticated user (NO org/permission scope; it's their own data). Ordering owns
// `orders`; event titles come from the catalog seam and refunded totals from settlement (HR-2).
@Injectable()
export class MeService {
  constructor(
    @Inject(DB) private readonly db: AnyDb,
    @Inject(CATALOG_PROVIDER) private readonly catalog: CatalogProvider,
    private readonly settlementRefunds: RefundService,
  ) {}

  async orders(userId: string): Promise<MyOrder[]> {
    const rows = await this.db
      .select({
        id: orders.id,
        eventId: orders.eventId,
        status: orders.status,
        currency: orders.currency,
        subtotalCents: orders.subtotalCents,
        taxCents: orders.taxCents,
        feeCents: orders.feeCents,
        amountCents: orders.amountCents,
        createdAt: orders.createdAt,
      })
      .from(orders)
      .where(eq(orders.buyerId, userId))
      .orderBy(desc(orders.createdAt))
      .limit(200);

    const purchases = rows.filter((r) => PURCHASE_STATUSES.includes(r.status as never));
    if (purchases.length === 0) return [];

    const refundMap = await this.settlementRefunds.refundedTotalsForOrders(purchases.map((r) => r.id));

    // Resolve event titles/dates once per distinct event.
    const eventIds = [...new Set(purchases.map((r) => r.eventId))];
    const events = await Promise.all(eventIds.map((id) => this.catalog.getEvent(id)));
    const eventById = new Map(events.filter((e): e is NonNullable<typeof e> => !!e).map((e) => [e.id, e]));

    return purchases.map((r) => {
      const ev = eventById.get(r.eventId);
      return {
        id: r.id,
        eventId: r.eventId,
        eventTitle: ev?.title ?? null,
        eventStartsAt: ev?.startsAt ? new Date(ev.startsAt).toISOString() : null,
        status: r.status,
        currency: r.currency,
        subtotalCents: r.subtotalCents,
        taxCents: r.taxCents,
        feeCents: r.feeCents,
        amountCents: r.amountCents,
        refundedCents: refundMap[r.id] ?? 0,
        createdAt: r.createdAt ? new Date(r.createdAt).toISOString() : null,
      };
    });
  }
}
