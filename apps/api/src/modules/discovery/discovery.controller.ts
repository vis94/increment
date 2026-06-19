import { Controller, Get, Param, Query } from '@nestjs/common';
import { DiscoveryService } from './discovery.service';

// Public, unauthenticated buyer-facing reads (no @RequirePermissions ⇒ the PermissionsGuard lets
// them through; the AuthGuard allows anonymous). Only PUBLISHED events / ACTIVE tiers are exposed.
@Controller()
export class DiscoveryController {
  constructor(private readonly discovery: DiscoveryService) {}

  // Marketplace listing. ?limit (≤100, default 20) & ?offset for pagination; ?category facet.
  @Get('events')
  list(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Query('category') category?: string,
  ) {
    return this.discovery.listEvents({
      limit: limit !== undefined ? Number(limit) : undefined,
      offset: offset !== undefined ? Number(offset) : undefined,
      category: category || null,
    });
  }

  // SEO event page: /e/:orgSlug/:eventSlug.
  @Get('e/:orgSlug/:eventSlug')
  page(@Param('orgSlug') orgSlug: string, @Param('eventSlug') eventSlug: string) {
    return this.discovery.getEventPage(orgSlug, eventSlug);
  }
}
