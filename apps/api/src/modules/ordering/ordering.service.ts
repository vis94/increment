import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { DB } from '../../db/db.module';
import { holdGroups, holds, orders } from '../../db/schema/ordering';
import { processedWebhookEvents } from '../../db/schema/settlement';
// NOTE: ordering reads catalog/identity tables directly here for pricing + the connected
// account. When the catalog module lands (Phase 3) this should move behind a CatalogProvider
// (HR-2); until then there is no provider to call. Documented, not silent.
import { events, ticketTypes } from '../../db/schema/catalog';
import { organizations } from '../../db/schema/identity';
import {
  SETTLEMENT_PROVIDER,
  type SettlementEvent,
  type SettlementProvider,
} from '../settlement/settlement-provider';
import {
  createHoldGroup,
  createOrderForHoldGroup,
  markOrderPaid,
  markOrderPaymentFailed,
  HoldExpiredError,
  InsufficientInventoryError,
  type HoldLine,
} from './inventory';
import { computeFeeCents, resolveFeePolicy } from './fees';

@Injectable()
export class OrderingService {
  // Driver-agnostic (like inventory.ts's AnyDb): the DI token provides node-postgres in the
  // app, while tests construct this service with PGlite. Both satisfy PgDatabase.
  constructor(
    @Inject(DB) private readonly db: PgDatabase<any, any, any>,
    @Inject(SETTLEMENT_PROVIDER) private readonly settlement: SettlementProvider,
  ) {}

  // POST /holds — AVAILABLE → HELD (§7.3 phase 1). Validates the requested types belong to the
  // event and respect max-per-order, then delegates to the atomic, oversell-proof hold (F1/F9).
  async createHold(params: {
    eventId: string;
    lines: HoldLine[];
  }): Promise<{ holdGroupId: string; expiresAt: Date }> {
    if (!params.eventId) throw new BadRequestException('eventId is required');
    if (!params.lines?.length) throw new BadRequestException('at least one line item is required');

    const types = await this.db
      .select()
      .from(ticketTypes)
      .where(eq(ticketTypes.eventId, params.eventId));
    const byId = new Map(types.map((t) => [t.id, t]));

    for (const line of params.lines) {
      const tt = byId.get(line.ticketTypeId);
      if (!tt) throw new BadRequestException(`unknown ticket type ${line.ticketTypeId} for event`);
      if (!Number.isInteger(line.qty) || line.qty <= 0)
        throw new BadRequestException('qty must be a positive integer');
      if (tt.maxPerOrder != null && line.qty > tt.maxPerOrder)
        throw new BadRequestException(`qty exceeds max per order (${tt.maxPerOrder})`);
    }

    try {
      return await createHoldGroup(this.db, { eventId: params.eventId, lines: params.lines });
    } catch (e) {
      if (e instanceof InsufficientInventoryError)
        throw new ConflictException({ code: 'INSUFFICIENT_INVENTORY', ticketTypeId: e.ticketTypeId });
      throw e;
    }
  }

  // POST /orders — HELD → RESERVED (§7.3 phase 2). Computes amounts server-side (INV-5), writes
  // the order in a committed tx, THEN (outside any tx — HR-4) creates the Stripe PaymentIntent
  // and returns its client_secret for the browser to confirm (HR-5).
  async createOrder(params: {
    holdGroupId: string;
    buyerId: string;
    idempotencyKey: string;
  }): Promise<{ orderId: string; clientSecret: string; amountCents: number }> {
    const [group] = await this.db
      .select()
      .from(holdGroups)
      .where(eq(holdGroups.id, params.holdGroupId));
    if (!group) throw new NotFoundException('hold group not found');

    const groupHolds = await this.db
      .select()
      .from(holds)
      .where(eq(holds.holdGroupId, params.holdGroupId));
    if (groupHolds.length === 0) throw new NotFoundException('hold group has no holds');

    const [event] = await this.db.select().from(events).where(eq(events.id, group.eventId));
    if (!event) throw new NotFoundException('event not found');
    const [org] = await this.db
      .select()
      .from(organizations)
      .where(eq(organizations.id, event.organizationId));
    if (!org) throw new NotFoundException('organization not found');

    const types = await this.db
      .select()
      .from(ticketTypes)
      .where(eq(ticketTypes.eventId, group.eventId));
    const priceById = new Map(types.map((t) => [t.id, t.priceCents]));

    const lines = groupHolds.map((h) => {
      const unitPriceCents = priceById.get(h.ticketTypeId);
      if (unitPriceCents == null)
        throw new NotFoundException(`price not found for ticket type ${h.ticketTypeId}`);
      return { ticketTypeId: h.ticketTypeId, qty: h.qty, unitPriceCents };
    });

    const faceCents = lines.reduce((s, l) => s + l.qty * l.unitPriceCents, 0);
    const totalQty = lines.reduce((s, l) => s + l.qty, 0);
    const policy = resolveFeePolicy({ event, org });
    const feeCents = computeFeeCents(faceCents, totalQty, policy);

    let order: { id: string; amountCents: number };
    try {
      order = await createOrderForHoldGroup(this.db, {
        holdGroupId: params.holdGroupId,
        buyerId: params.buyerId,
        organizationId: org.id,
        eventId: event.id,
        currency: event.currency,
        idempotencyKey: params.idempotencyKey,
        feeCents,
        lines,
      });
    } catch (e) {
      if (e instanceof HoldExpiredError)
        throw new ConflictException({ code: 'HOLD_EXPIRED', holdGroupId: params.holdGroupId });
      throw e;
    }

    // HR-4 — the network call to Stripe happens AFTER the order tx has committed.
    const charge = await this.settlement.createCharge({
      orderId: order.id,
      amountCents: order.amountCents,
      currency: event.currency,
      applicationFeeCents: feeCents,
      destinationAccountId: org.stripeAccountId,
    });

    await this.db
      .update(orders)
      .set({ paymentIntentId: charge.paymentIntentId })
      .where(eq(orders.id, order.id));

    return { orderId: order.id, clientSecret: charge.clientSecret, amountCents: order.amountCents };
  }

  // Webhook completion (§7.3 phase 3, HR-5). Verified+normalized upstream by the controller.
  // Dedup (processed_webhook_events) and the status-guarded state transition run in ONE tx so
  // a duplicate/retried delivery is exactly-once (F6) and a mid-flight failure replays (F5).
  async handleSettlementEvent(
    evt: SettlementEvent,
  ): Promise<{ status: 'finalized' | 'payment_failed' | 'duplicate' | 'ignored' }> {
    if (evt.type === 'unhandled' || !evt.paymentIntentId) {
      await this.db
        .insert(processedWebhookEvents)
        .values({ eventId: evt.id, type: evt.rawType })
        .onConflictDoNothing();
      return { status: 'ignored' };
    }

    const [order] = await this.db
      .select({ id: orders.id })
      .from(orders)
      .where(eq(orders.paymentIntentId, evt.paymentIntentId));

    // F5 — charge exists at Stripe but our order row isn't visible yet (or ever). Signal a
    // non-2xx so Stripe re-delivers; the idempotent handler completes it on a later retry.
    if (!order) throw new NotFoundException('no order for payment intent');

    const payment = { paymentIntentId: evt.paymentIntentId, amountCents: evt.amountCents };

    return this.db.transaction(async (tx) => {
      const inserted = await tx
        .insert(processedWebhookEvents)
        .values({ eventId: evt.id, type: evt.rawType })
        .onConflictDoNothing()
        .returning({ eventId: processedWebhookEvents.eventId });

      if (inserted.length === 0) return { status: 'duplicate' as const }; // already processed (F6)

      if (evt.type === 'payment_succeeded') {
        await markOrderPaid(tx, { orderId: order.id, payment });
        return { status: 'finalized' as const };
      }
      await markOrderPaymentFailed(tx, { orderId: order.id, payment });
      return { status: 'payment_failed' as const };
    });
  }
}
