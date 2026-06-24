import { BadRequestException, Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { RateLimitGuard } from '../../shared/rate-limit.guard';
import { MarketingService } from './marketing.service';

// Public, unauthenticated top-of-funnel ingest (like the buyer-facing ordering routes — guest
// browsers have no session). Rate-limited per instance as cheap bot/abuse defense; the tenant is
// derived from the event server-side, and only client-reportable steps are accepted (the service
// rejects conversion steps), so funnel data can't be forged.
@Controller()
export class MarketingController {
  constructor(private readonly marketing: MarketingService) {}

  @Post('funnel')
  @HttpCode(202)
  @UseGuards(new RateLimitGuard({ bucket: 'funnel', limit: 60, windowMs: 60_000 }))
  async recordFunnel(
    @Body()
    body: {
      eventId?: string;
      step?: 'EVENT_VIEWED' | 'CHECKOUT_STARTED' | 'ABANDONED';
      sessionId?: string;
      utmSource?: string;
      utmMedium?: string;
      utmCampaign?: string;
      metadata?: Record<string, unknown>;
    },
  ) {
    if (!body?.eventId || !body?.step || !body?.sessionId)
      throw new BadRequestException('eventId, step and sessionId are required');

    await this.marketing.ingestClientFunnelEvent({
      eventId: body.eventId,
      step: body.step,
      sessionId: body.sessionId,
      utmSource: body.utmSource ?? null,
      utmMedium: body.utmMedium ?? null,
      utmCampaign: body.utmCampaign ?? null,
      metadata: body.metadata ?? {},
    });
    return { status: 'recorded' };
  }
}
