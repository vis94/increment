import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { DB } from '../../db/db.module';
import { isMaintenanceMode } from '../../shared/platform-flags';
import { holdGroups, holds, orders } from '../../db/schema/ordering';
import { processedWebhookEvents } from '../../db/schema/settlement';
// Catalog data (events, ticket types, prices) is read through the CatalogProvider seam (HR-2),
// never by touching catalog's tables. The organizations read below is the one remaining direct
// cross-context read (the org's connected account + fee config) — that identity seam is a
// follow-up cleanup, documented not silent.
import { organizations } from '../../db/schema/identity';
import { CATALOG_PROVIDER, type CatalogProvider } from '../catalog/catalog-provider';
import {
  SETTLEMENT_PROVIDER,
  type SettlementEvent,
  type SettlementProvider,
  type TaxAddress,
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
import {
  MARKETING_PROVIDER,
  type ConsentChannel,
  type MarketingProvider,
} from '../marketing/marketing-provider';

@Injectable()
export class OrderingService {
  private readonly log = new Logger(OrderingService.name);

  // Driver-agnostic (like inventory.ts's AnyDb): the DI token provides node-postgres in the
  // app, while tests construct this service with PGlite. Both satisfy PgDatabase.
  constructor(
    @Inject(DB) private readonly db: PgDatabase<any, any, any>,
    @Inject(SETTLEMENT_PROVIDER) private readonly settlement: SettlementProvider,
    @Inject(CATALOG_PROVIDER) private readonly catalog: CatalogProvider,
    @Inject(MARKETING_PROVIDER) private readonly marketing: MarketingProvider,
  ) {}

  // Run a marketing-capture write so it can NEVER fail the checkout it rides along with — a
  // failure is logged and swallowed (analytics/consent capture is best-effort vs. the sale).
  private async safelyCapture(label: string, fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
    } catch (e) {
      this.log.warn(`marketing capture failed (${label}): ${(e as Error).message}`);
    }
  }

  // POST /holds — AVAILABLE → HELD (§7.3 phase 1). Validates the requested types belong to the
  // event and respect max-per-order, then delegates to the atomic, oversell-proof hold (F1/F9).
  async createHold(params: {
    eventId: string;
    lines: HoldLine[];
    sessionId?: string | null; // browser session, for funnel stitching (optional)
  }): Promise<{ holdGroupId: string; expiresAt: Date }> {
    // Global kill switch (9.6) — halt all new sales platform-wide without a deploy.
    if (await isMaintenanceMode(this.db)) throw new ServiceUnavailableException('maintenance.active');
    if (!params.eventId) throw new BadRequestException('eventId is required');
    if (!params.lines?.length) throw new BadRequestException('at least one line item is required');

    // Only a live event sells (blocks CANCELLED — whose inventory rows still exist — and DRAFT/
    // COMPLETED). Without this, a cancelled event could still take holds (Phase 5).
    const event = await this.catalog.getEvent(params.eventId);
    if (!event) throw new NotFoundException('event not found');
    if (event.status !== 'PUBLISHED') throw new BadRequestException('event is not on sale');

    const types = await this.catalog.getTicketTypes(params.eventId);
    const byId = new Map(types.map((t) => [t.id, t]));

    for (const line of params.lines) {
      const tt = byId.get(line.ticketTypeId);
      if (!tt) throw new BadRequestException(`unknown ticket type ${line.ticketTypeId} for event`);
      if (!Number.isInteger(line.qty) || line.qty <= 0)
        throw new BadRequestException('qty must be a positive integer');
      if (tt.maxPerOrder != null && line.qty > tt.maxPerOrder)
        throw new BadRequestException(`qty exceeds max per order (${tt.maxPerOrder})`);
    }

    let result: { holdGroupId: string; expiresAt: Date };
    try {
      result = await createHoldGroup(this.db, { eventId: params.eventId, lines: params.lines });
    } catch (e) {
      if (e instanceof InsufficientInventoryError)
        throw new ConflictException({ code: 'INSUFFICIENT_INVENTORY', ticketTypeId: e.ticketTypeId });
      throw e;
    }

    // Funnel: HELD reached (§7). Best-effort; skipped when the client sent no session.
    if (params.sessionId) {
      await this.safelyCapture('HOLD_CREATED', () =>
        this.marketing.recordServerFunnelEvent({
          eventId: params.eventId,
          step: 'HOLD_CREATED',
          sessionId: params.sessionId,
          holdGroupId: result.holdGroupId,
        }),
      );
    }
    return result;
  }

  // POST /orders — HELD → RESERVED (§7.3 phase 2). Computes amounts server-side (INV-5), writes
  // the order in a committed tx, THEN (outside any tx — HR-4) creates the Stripe PaymentIntent
  // and returns its client_secret for the browser to confirm (HR-5).
  async createOrder(params: {
    holdGroupId: string;
    buyerId: string;
    idempotencyKey: string;
    code?: string; // optional promo/discount code
    address?: TaxAddress | null; // buyer billing address for sales-tax nexus (ADR-011)
    sessionId?: string | null; // browser session for funnel stitching (best-effort; never affects the sale)
  }): Promise<{ orderId: string; clientSecret: string; amountCents: number }> {
    // Global kill switch (9.6) — no new orders while maintenance mode is on.
    if (await isMaintenanceMode(this.db)) throw new ServiceUnavailableException('maintenance.active');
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

    const event = await this.catalog.getEvent(group.eventId);
    if (!event) throw new NotFoundException('event not found');
    const [org] = await this.db
      .select()
      .from(organizations)
      .where(eq(organizations.id, event.organizationId));
    if (!org) throw new NotFoundException('organization not found');
    // Money-safety gate (Phase 6, ADR-012): a platform-suspended org takes no new orders, even for
    // already-published events. Existing tickets stay valid; this only stops new charges.
    if (org.suspendedAt != null) throw new ForbiddenException('org.suspended');

    const types = await this.catalog.getTicketTypes(group.eventId);
    const priceById = new Map(types.map((t) => [t.id, t.priceCents]));

    const lines = groupHolds.map((h) => {
      const unitPriceCents = priceById.get(h.ticketTypeId);
      if (unitPriceCents == null)
        throw new NotFoundException(`price not found for ticket type ${h.ticketTypeId}`);
      return { ticketTypeId: h.ticketTypeId, qty: h.qty, unitPriceCents };
    });

    const faceCents = lines.reduce((s, l) => s + l.qty * l.unitPriceCents, 0);
    const totalQty = lines.reduce((s, l) => s + l.qty, 0);

    // Promo code (resolved server-side, INV-5). Throws a 4xx for an invalid/expired/maxed code.
    const discount = await this.catalog.resolveDiscount({
      organizationId: org.id,
      eventId: event.id,
      code: params.code,
      buyerId: params.buyerId,
      lines,
    });
    const discountCents = discount?.amountCents ?? 0;

    // Platform fee is computed on the post-discount ticket value (the real transaction value).
    const policy = resolveFeePolicy({ event, org });
    const feeCents = computeFeeCents(faceCents - discountCents, totalQty, policy);

    // Sales tax (ADR-011) on the taxable, post-discount portion — the discount is allocated to the
    // taxable share proportionally. Network call to the provider; done OUTSIDE any tx (HR-4).
    const taxableById = new Map(types.map((t) => [t.id, t.taxable]));
    const taxableSubtotal = lines
      .filter((l) => taxableById.get(l.ticketTypeId))
      .reduce((s, l) => s + l.qty * l.unitPriceCents, 0);
    const discountOnTaxable =
      faceCents > 0 ? Math.round((discountCents * taxableSubtotal) / faceCents) : 0;
    const { taxCents } = await this.settlement.calculateTax({
      reference: params.holdGroupId,
      currency: event.currency,
      taxableAmountCents: Math.max(0, taxableSubtotal - discountOnTaxable),
      address: params.address ?? null,
    });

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
        discountCents,
        taxCents,
        discountCodeId: discount?.discountCodeId ?? null,
        lines,
        recordRedemption: discount
          ? (tx, orderId) =>
              this.catalog.recordRedemption(tx, {
                discountCodeId: discount.discountCodeId,
                orderId,
                buyerId: params.buyerId,
                amountCents: discount.amountCents,
              })
          : undefined,
      });
    } catch (e) {
      if (e instanceof HoldExpiredError)
        throw new ConflictException({ code: 'HOLD_EXPIRED', holdGroupId: params.holdGroupId });
      throw e;
    }

    // Funnel: payment initiated (§7). Best-effort; skipped when the client sent no session. The
    // sale itself captures NO consent or demographics — those live on the account (signup +
    // profile) and a post-purchase nudge, never the (often guest) checkout. See §12 (2026-06-17).
    if (params.sessionId) {
      await this.safelyCapture('PAYMENT_STARTED', () =>
        this.marketing.recordServerFunnelEvent({
          eventId: event.id,
          step: 'PAYMENT_STARTED',
          sessionId: params.sessionId,
          userId: params.buyerId,
          holdGroupId: params.holdGroupId,
          orderId: order.id,
        }),
      );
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

  // Post-purchase marketing opt-in (the confirmation-page nudge, §12 2026-06-17). NOT at checkout
  // — a separate, explicit buyer action after the sale. Resolves the buyer + organizer from the
  // order (ordering owns it; HR-2) and records consent through the marketing seam (HR-9). The
  // order id is an unguessable UUID and this only ever GRANTS (fail-safe); a signed post-purchase
  // token can harden it later. Unlike the funnel, this is a deliberate action, so failures surface.
  async recordPostPurchaseConsent(params: {
    orderId: string;
    channels: { email?: boolean; sms?: boolean };
    proofText?: string | null;
    ipAddress?: string | null;
  }): Promise<{ status: 'recorded'; channels: ConsentChannel[] }> {
    const [order] = await this.db
      .select({ buyerId: orders.buyerId, organizationId: orders.organizationId })
      .from(orders)
      .where(eq(orders.id, params.orderId));
    if (!order) throw new NotFoundException('order not found');

    const channels: ConsentChannel[] = [];
    if (params.channels.email) channels.push('EMAIL');
    if (params.channels.sms) channels.push('SMS');

    for (const channel of channels) {
      await this.marketing.recordConsent({
        organizationId: order.organizationId,
        userId: order.buyerId,
        channel,
        status: 'GRANTED',
        source: 'post_purchase_nudge',
        proofText: params.proofText ?? null,
        ipAddress: params.ipAddress ?? null,
      });
    }
    return { status: 'recorded', channels };
  }

  // Webhook completion (§7.3 phase 3, HR-5). Verified+normalized upstream by the controller.
  // Dedup (processed_webhook_events) and the status-guarded state transition run in ONE tx so
  // a duplicate/retried delivery is exactly-once (F6) and a mid-flight failure replays (F5).
  // NOTE: this path is deliberately NOT gated by maintenance mode (the kill switch only stops NEW
  // holds/orders) — an already-paid order MUST still finalize + issue tickets during maintenance.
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
      .select({ id: orders.id, eventId: orders.eventId, holdGroupId: orders.holdGroupId })
      .from(orders)
      .where(eq(orders.paymentIntentId, evt.paymentIntentId));

    // F5 — charge exists at Stripe but our order row isn't visible yet (or ever). Signal a
    // non-2xx so Stripe re-delivers; the idempotent handler completes it on a later retry.
    if (!order) throw new NotFoundException('no order for payment intent');

    const payment = { paymentIntentId: evt.paymentIntentId, amountCents: evt.amountCents };

    const result = await this.db.transaction(async (tx) => {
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

    // Funnel: conversion. Server-emitted (no browser session here) — stitched via order/hold ids.
    // Outside the tx and best-effort, so it can never affect exactly-once finalization (F6).
    if (result.status === 'finalized') {
      await this.safelyCapture('PURCHASED', () =>
        this.marketing.recordServerFunnelEvent({
          eventId: order.eventId,
          step: 'PURCHASED',
          orderId: order.id,
          holdGroupId: order.holdGroupId,
        }),
      );
    }
    return result;
  }
}
