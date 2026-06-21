import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Req } from '@nestjs/common';
import type { RequestWithPrincipal } from '../identity/auth.guard';
import { RequirePermissions } from '../identity/require-permissions.decorator';
import { PERMISSIONS } from '../identity/permissions';
import {
  CatalogService,
  type CreateEventDto,
  type CreatePerformerDto,
  type CreateTicketTypeDto,
  type CreateVenueDto,
  type UpdateEventDto,
  type UpdatePerformerDto,
  type UpdateTicketTypeDto,
  type UpdateVenueDto,
} from './catalog.service';

// Organizer authoring surface. All routes are org-scoped: the `:orgId` path param is what the
// global PermissionsGuard checks the caller's permissions against (INV-3/INV-6), and the service
// independently verifies the target event belongs to that org. Public/buyer-facing event reads
// live in the discovery context, not here.
@Controller('orgs/:orgId/events')
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.EVENT_VIEW)
  list(@Param('orgId') orgId: string) {
    return this.catalog.listEvents(orgId);
  }

  // Per-event sold/capacity rollup for the Events table. Declared BEFORE @Get(':eventId') so the
  // literal path wins over the param route.
  @Get('summary')
  @RequirePermissions(PERMISSIONS.EVENT_VIEW)
  summaries(@Param('orgId') orgId: string) {
    return this.catalog.listEventSummaries(orgId);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.EVENT_CREATE)
  create(@Param('orgId') orgId: string, @Body() body: CreateEventDto) {
    return this.catalog.createEvent(orgId, body);
  }

  @Get(':eventId')
  @RequirePermissions(PERMISSIONS.EVENT_VIEW)
  detail(@Param('orgId') orgId: string, @Param('eventId') eventId: string) {
    return this.catalog.getEventDetail(orgId, eventId);
  }

  @Patch(':eventId')
  @RequirePermissions(PERMISSIONS.EVENT_CREATE)
  update(
    @Param('orgId') orgId: string,
    @Param('eventId') eventId: string,
    @Body() body: UpdateEventDto,
  ) {
    return this.catalog.updateEvent(orgId, eventId, body);
  }

  @Post(':eventId/publish')
  @RequirePermissions(PERMISSIONS.EVENT_PUBLISH)
  publish(@Param('orgId') orgId: string, @Param('eventId') eventId: string) {
    return this.catalog.publishEvent(orgId, eventId);
  }

  @Post(':eventId/cancel')
  @RequirePermissions(PERMISSIONS.EVENT_CANCEL)
  cancel(@Param('orgId') orgId: string, @Param('eventId') eventId: string, @Req() req: RequestWithPrincipal) {
    const ip = (req.headers['x-forwarded-for'] as string | undefined) ?? req.ip ?? null;
    return this.catalog.cancelEvent(orgId, eventId, req.principal!.userId, ip);
  }

  @Post(':eventId/ticket-types')
  @RequirePermissions(PERMISSIONS.EVENT_CREATE)
  createTicketType(
    @Param('orgId') orgId: string,
    @Param('eventId') eventId: string,
    @Body() body: CreateTicketTypeDto,
  ) {
    return this.catalog.createTicketType(orgId, eventId, body);
  }

  @Patch(':eventId/ticket-types/:ticketTypeId')
  @RequirePermissions(PERMISSIONS.EVENT_CREATE)
  updateTicketType(
    @Param('orgId') orgId: string,
    @Param('eventId') eventId: string,
    @Param('ticketTypeId') ticketTypeId: string,
    @Body() body: UpdateTicketTypeDto,
  ) {
    return this.catalog.updateTicketType(orgId, eventId, ticketTypeId, body);
  }

  // ── Lineup / performers (Spotify embed) ──────────────────────────────────────
  @Post(':eventId/performers')
  @RequirePermissions(PERMISSIONS.EVENT_CREATE)
  addPerformer(
    @Param('orgId') orgId: string,
    @Param('eventId') eventId: string,
    @Body() body: CreatePerformerDto,
  ) {
    return this.catalog.addPerformer(orgId, eventId, body);
  }

  @Patch(':eventId/performers/:performerId')
  @RequirePermissions(PERMISSIONS.EVENT_CREATE)
  updatePerformer(
    @Param('orgId') orgId: string,
    @Param('eventId') eventId: string,
    @Param('performerId') performerId: string,
    @Body() body: UpdatePerformerDto,
  ) {
    return this.catalog.updatePerformer(orgId, eventId, performerId, body);
  }

  @Delete(':eventId/performers/:performerId')
  @HttpCode(204)
  @RequirePermissions(PERMISSIONS.EVENT_CREATE)
  removePerformer(
    @Param('orgId') orgId: string,
    @Param('eventId') eventId: string,
    @Param('performerId') performerId: string,
  ) {
    return this.catalog.removePerformer(orgId, eventId, performerId);
  }
}

// Venue authoring — org-scoped, reused across the org's events. Managing venues is part of event
// authoring, so it reuses the event permissions (view to list, create to mutate).
@Controller('orgs/:orgId/venues')
export class VenuesController {
  constructor(private readonly catalog: CatalogService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.EVENT_VIEW)
  list(@Param('orgId') orgId: string) {
    return this.catalog.listVenues(orgId);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.EVENT_CREATE)
  create(@Param('orgId') orgId: string, @Body() body: CreateVenueDto) {
    return this.catalog.createVenue(orgId, body);
  }

  @Patch(':venueId')
  @RequirePermissions(PERMISSIONS.EVENT_CREATE)
  update(
    @Param('orgId') orgId: string,
    @Param('venueId') venueId: string,
    @Body() body: UpdateVenueDto,
  ) {
    return this.catalog.updateVenue(orgId, venueId, body);
  }
}

// Spotify artist search for the lineup editor (full-API mode). Org-scoped (the guard checks
// event:create against :orgId). Returns [] when Spotify isn't configured — the UI then shows manual
// entry. The Spotify secret stays server-side (the seam never reaches the client).
@Controller('orgs/:orgId/artists')
export class ArtistSearchController {
  constructor(private readonly catalog: CatalogService) {}

  @Get('config')
  @RequirePermissions(PERMISSIONS.EVENT_VIEW)
  config() {
    return { searchEnabled: this.catalog.artistsConfigured() };
  }

  @Get('search')
  @RequirePermissions(PERMISSIONS.EVENT_CREATE)
  search(@Query('q') q?: string) {
    return this.catalog.searchArtists(q ?? '');
  }
}
