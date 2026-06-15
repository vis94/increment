import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  Inject,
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
import { OrderingService } from './ordering.service';
import { IdempotencyInterceptor } from './idempotency.interceptor';

interface HoldLineDto {
  ticketTypeId: string;
  qty: number;
}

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
  ) {}

  // Rate-limited (Phase 3 bot defense) — holds are the cheapest endpoint to abuse (inventory
  // griefing), so a slightly looser per-IP limit than orders. Limits are per API instance.
  @Post('holds')
  @HttpCode(200)
  @UseGuards(new RateLimitGuard({ limit: 20, windowMs: 60_000 }))
  @UseInterceptors(IdempotencyInterceptor)
  async createHold(@Body() body: { eventId?: string; lines?: HoldLineDto[] }) {
    if (!body?.eventId) throw new BadRequestException('eventId is required');
    return this.ordering.createHold({ eventId: body.eventId, lines: body.lines ?? [] });
  }

  // Rate-limited tighter than holds — each order creates a Stripe PaymentIntent (a real,
  // costlier side effect), so we cap creation attempts per IP harder.
  @Post('orders')
  @HttpCode(200)
  @UseGuards(new RateLimitGuard({ limit: 10, windowMs: 60_000 }))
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

    return this.ordering.handleSettlementEvent(event);
  }
}
