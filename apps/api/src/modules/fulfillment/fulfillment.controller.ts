import { Body, Controller, Delete, ForbiddenException, Get, Param, Post, Query, Req } from '@nestjs/common';
import { RequirePermissions } from '../identity/require-permissions.decorator';
import { PERMISSIONS } from '../identity/permissions';
import type { RequestWithPrincipal } from '../identity/auth.guard';
import { FulfillmentService, type OfflineScan } from './fulfillment.service';

interface IssueScanTokenDto {
  label?: string;
  expiresAt?: string; // ISO; omitted ⇒ no expiry (rely on revoke)
}
interface ScanDto {
  token: string; // the QR's signed compact JWS
  device?: string;
  gate?: string;
}
interface ReconcileDto {
  scans: OfflineScan[];
}

// Door / fulfillment surface (ADR-009). Two auth modes coexist (see AuthGuard): issuing/revoking
// scan tokens is org-admin work (cookie session, org:manage_members — a scan token canNOT mint
// more tokens); scanning uses the event-scoped scan token (ticket:scan). JWKS is public so an
// offline scanner can fetch verification keys.
@Controller()
export class FulfillmentController {
  constructor(private readonly fulfillment: FulfillmentService) {}

  // ── Scan-token administration (cookie auth; org:manage_members) ──────────────
  @Post('orgs/:orgId/events/:eventId/scan-tokens')
  @RequirePermissions(PERMISSIONS.ORG_MANAGE_MEMBERS)
  async issueScanToken(
    @Param('orgId') orgId: string,
    @Param('eventId') eventId: string,
    @Body() body: IssueScanTokenDto,
    @Req() req: RequestWithPrincipal,
  ) {
    return this.fulfillment.issueScanToken({
      organizationId: orgId,
      eventId,
      createdByUserId: req.principal!.userId,
      label: body.label,
      expiresAt: body.expiresAt ? new Date(body.expiresAt) : null,
    });
  }

  @Delete('orgs/:orgId/events/:eventId/scan-tokens/:tokenId')
  @RequirePermissions(PERMISSIONS.ORG_MANAGE_MEMBERS)
  async revokeScanToken(@Param('orgId') orgId: string, @Param('tokenId') tokenId: string) {
    const revoked = await this.fulfillment.revokeScanToken({ id: tokenId, organizationId: orgId });
    return { revoked };
  }

  // ── Scanning (scan-token OR logged-in door staff; ticket:scan) ───────────────
  @Post('orgs/:orgId/events/:eventId/scan')
  @RequirePermissions(PERMISSIONS.TICKET_SCAN)
  async scan(
    @Param('orgId') orgId: string,
    @Param('eventId') eventId: string,
    @Body() body: ScanDto,
    @Req() req: RequestWithPrincipal,
  ) {
    this.assertScanScope(req, orgId, eventId);
    return this.fulfillment.redeemOnline({
      organizationId: orgId,
      eventId,
      token: body.token,
      device: body.device,
      gate: body.gate,
      scannedByUserId: req.principal?.userId ?? null,
    });
  }

  @Post('orgs/:orgId/events/:eventId/scan/reconcile')
  @RequirePermissions(PERMISSIONS.TICKET_SCAN)
  async reconcile(
    @Param('orgId') orgId: string,
    @Param('eventId') eventId: string,
    @Body() body: ReconcileDto,
    @Req() req: RequestWithPrincipal,
  ) {
    this.assertScanScope(req, orgId, eventId);
    return this.fulfillment.reconcileOffline({ organizationId: orgId, eventId, scans: body.scans ?? [] });
  }

  @Get('orgs/:orgId/events/:eventId/revocations')
  @RequirePermissions(PERMISSIONS.TICKET_SCAN)
  async revocations(
    @Param('orgId') orgId: string,
    @Param('eventId') eventId: string,
    @Query('since') since: string | undefined,
    @Req() req: RequestWithPrincipal,
  ) {
    this.assertScanScope(req, orgId, eventId);
    return this.fulfillment.getRevocationList({
      organizationId: orgId,
      eventId,
      since: since ? new Date(since) : undefined,
    });
  }

  // ── Public: signature-verification keys for offline scanners ─────────────────
  @Get('events/:eventId/jwks')
  async jwks() {
    return this.fulfillment.getJwks();
  }

  // A scan TOKEN is bound to one event; reject if the route doesn't match its scope. Cookie-authed
  // staff have no scanToken — PermissionsGuard already checked ticket:scan in :orgId, and the
  // service enforces tenant on each ticket.
  private assertScanScope(req: RequestWithPrincipal, orgId: string, eventId: string): void {
    const st = req.scanToken;
    if (st && (st.organizationId !== orgId || st.eventId !== eventId)) {
      throw new ForbiddenException('scan token is not valid for this event');
    }
  }
}
