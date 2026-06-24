import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Req,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { RateLimitGuard } from '../../shared/rate-limit.guard';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { DB } from '../../db/db.module';
import type { Db } from '../../db/client';
import type { RequestWithPrincipal } from '../identity/auth.guard';
import { findOrCreateGuestByEmail } from '../identity/identity.service';
import {
  SETTLEMENT_PROVIDER,
  type SettlementProvider,
} from '../settlement/settlement-provider';
import { ConnectService } from '../settlement/connect.service';
import { SettlementWebhookService } from '../settlement/settlement-webhook.service';
import { OrderingService } from './ordering.service';
import { OrderRefundService } from './refund.service';
import { IdempotencyInterceptor } from './idempotency.interceptor';

interface HoldLineDto {
  ticketTypeId: string;
  qty: number;
}

// Fallback proof-of-consent text (HR-9) recorded when the client doesn't pass the exact opt-in
// language it showed on the confirmation page.
const NUDGE_CONSENT_PROOF_TEXT =
  'Buyer opted in to marketing from this organizer via the post-purchase confirmation page (default text — exact UI copy not supplied).';

// Buyer-facing checkout (§7). These routes are intentionally PUBLIC — guest checkout (§4.2)
// means a buyer need not be authenticated; the buyer is the authenticated user when present,
// else a guest resolved by email. (The deliberate exception to "auth+RBAC on every endpoint";
// rate limiting / bot defense on these hot routes is Phase 3.) The webhook is public too, but
// authenticated by Stripe's signature, not a session.
@Controller()
export class OrderingController {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly ordering: OrderingService,
    @Inject(SETTLEMENT_PROVIDER) private readonly settlement: SettlementProvider,
    private readonly connect: ConnectService,
    private readonly settlementWebhooks: SettlementWebhookService,
    private readonly refunds: OrderRefundService,
  ) {}

  // Rate-limited (Phase 3 bot defense) — holds are the cheapest endpoint to abuse (inventory
  // griefing), so a slightly looser per-IP limit than orders. Limits are per API instance.
  @Post('holds')
  @HttpCode(200)
  @UseGuards(new RateLimitGuard({ bucket: 'holds', limit: 20, windowMs: 60_000 }))
  @UseInterceptors(IdempotencyInterceptor)
  async createHold(@Body() body: { eventId?: string; lines?: HoldLineDto[]; sessionId?: string }) {
    if (!body?.eventId) throw new BadRequestException('eventId is required');
    return this.ordering.createHold({
      eventId: body.eventId,
      lines: body.lines ?? [],
      sessionId: body.sessionId ?? null,
    });
  }

  // Rate-limited tighter than holds — each order creates a Stripe PaymentIntent (a real,
  // costlier side effect), so we cap creation attempts per IP harder.
  @Post('orders')
  @HttpCode(200)
  @UseGuards(new RateLimitGuard({ bucket: 'orders', limit: 10, windowMs: 60_000 }))
  @UseInterceptors(IdempotencyInterceptor)
  async createOrder(
    @Req() req: RequestWithPrincipal,
    @Headers('idempotency-key') idempotencyKey: string,
    @Body()
    body: {
      holdGroupId?: string;
      email?: string;
      name?: string;
      code?: string; // promo / discount code
      address?: { country?: string; postalCode?: string; state?: string }; // billing, for sales tax
      sessionId?: string; // browser session for funnel stitching (passive; no marketing input at checkout)
    },
  ) {
    if (!body?.holdGroupId) throw new BadRequestException('holdGroupId is required');

    // Resolve the buyer (§4.2): the authenticated user, else find-or-create a guest by email.
    let buyerId: string;
    if (req.principal) {
      buyerId = req.principal.userId;
    } else {
      if (!body.email) throw new BadRequestException('email is required for guest checkout');
      const guest = await findOrCreateGuestByEmail(this.db, body.email, body.name);
      buyerId = guest.id;
    }

    return this.ordering.createOrder({
      holdGroupId: body.holdGroupId,
      buyerId,
      idempotencyKey,
      code: body.code,
      address: body.address ?? null,
      sessionId: body.sessionId ?? null,
    });
  }

  // Post-purchase marketing opt-in nudge (§12). Public + rate-limited — the buyer (often a guest)
  // is on the confirmation page and may have no session; consent is tied to the order, not auth.
  // This is the ONLY consent path on the buyer side today (checkout itself collects none).
  @Post('orders/:orderId/consent')
  @HttpCode(200)
  @UseGuards(new RateLimitGuard({ bucket: 'consent', limit: 20, windowMs: 60_000 }))
  async recordOrderConsent(
    @Req() req: RequestWithPrincipal,
    @Param('orderId') orderId: string,
    @Body() body: { email?: boolean; sms?: boolean; proofText?: string },
  ) {
    return this.ordering.recordPostPurchaseConsent({
      orderId,
      channels: { email: body?.email, sms: body?.sms },
      proofText: body?.proofText ?? NUDGE_CONSENT_PROOF_TEXT,
      ipAddress: req.ip ?? null,
    });
  }

  // Stripe → us (HR-5). The body is verified by signature against the raw bytes (HR-1: the
  // actual Stripe SDK call lives in the settlement provider). Always 200 once accepted so
  // Stripe stops retrying; a bad signature is 400; an unresolved order is a 4xx/5xx so Stripe
  // re-delivers (F5).
  @Post('webhooks/stripe')
  @HttpCode(200)
  async stripeWebhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('stripe-signature') signature: string | undefined,
  ) {
    const raw = req.rawBody;
    if (!raw) throw new BadRequestException('missing raw body');

    let event;
    try {
      event = this.settlement.verifyWebhook(raw, signature);
    } catch (e) {
      throw new BadRequestException(`webhook signature verification failed: ${(e as Error).message}`);
    }

    // Connect KYC status changes go to settlement's ops handler (it owns the Stripe account
    // lifecycle and syncs the org via the identity seam); payment events drive the saga. Both
    // dedup against processed_webhook_events, so the endpoint stays exactly-once (F6).
    if (event.type === 'account_updated') {
      return this.connect.handleOpsEvent(event);
    }
    if (event.type === 'charge_refunded') {
      return this.refunds.handleChargeRefunded(event);
    }
    if (event.type === 'dispute_updated' || event.type === 'payout_updated') {
      return this.settlementWebhooks.handleOpsEvent(event);
    }
    return this.ordering.handleSettlementEvent(event);
  }
}
