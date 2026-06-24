import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { RequestWithPrincipal } from '../identity/auth.guard';
import { RequirePermissions } from '../identity/require-permissions.decorator';
import { PERMISSIONS } from '../identity/permissions';
import { AdminService } from './admin.service';

interface CreateOrgDto {
  name?: string;
  slug?: string;
  ownerEmail?: string;
}

interface SuspendDto {
  reason?: string;
}

interface FeeOverrideDto {
  feeBps?: number | null;
  feeFlatCents?: number | null;
}

interface MaintenanceDto {
  enabled?: boolean;
  note?: string;
}

// Platform-admin console API (Phase 6, ADR-012). Every route requires a PLATFORM-scoped
// permission, which only platform.admin holds (INV-6) — org members, even owners, are 403'd
// because the org:* admin keys are never in their per-org permission set. The :orgId param lets
// the PermissionsGuard scope-check, but platform admins span all tenants (principal.isPlatformAdmin).
// Privileged writes are audit-logged in the service (INV-9).
@Controller('admin')
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Get('orgs')
  @RequirePermissions(PERMISSIONS.ORG_VIEW_ALL)
  listOrgs(@Query('query') query?: string) {
    return this.admin.listOrganizations({ query });
  }

  @Get('orgs/:orgId')
  @RequirePermissions(PERMISSIONS.ORG_VIEW_ALL)
  getOrg(@Param('orgId') orgId: string) {
    return this.admin.getOrganization(orgId);
  }

  // Admin-initiated organizer onboarding: create the org and invite its owner to claim it.
  @Post('orgs')
  @RequirePermissions(PERMISSIONS.ORG_CREATE)
  createOrg(@Body() body: CreateOrgDto = {}, @Req() req: RequestWithPrincipal) {
    return this.admin.createOrgWithOwnerInvite({
      name: body.name ?? '',
      slug: body.slug ?? '',
      ownerEmail: body.ownerEmail ?? '',
      actorUserId: req.principal!.userId,
      ip: clientIp(req),
    });
  }

  @Post('orgs/:orgId/suspend')
  @RequirePermissions(PERMISSIONS.ORG_SUSPEND)
  suspend(
    @Param('orgId') orgId: string,
    @Body() body: SuspendDto = {},
    @Req() req: RequestWithPrincipal,
  ) {
    return this.admin.suspendOrg({
      orgId,
      reason: body.reason?.trim() || null,
      actorUserId: req.principal!.userId,
      ip: clientIp(req),
    });
  }

  @Post('orgs/:orgId/unsuspend')
  @RequirePermissions(PERMISSIONS.ORG_SUSPEND)
  unsuspend(@Param('orgId') orgId: string, @Req() req: RequestWithPrincipal) {
    return this.admin.unsuspendOrg({
      orgId,
      actorUserId: req.principal!.userId,
      ip: clientIp(req),
    });
  }

  @Patch('orgs/:orgId/fee')
  @RequirePermissions(PERMISSIONS.ORG_FEE_OVERRIDE)
  overrideFee(
    @Param('orgId') orgId: string,
    @Body() body: FeeOverrideDto = {},
    @Req() req: RequestWithPrincipal,
  ) {
    const feeBps = normalizeFee(body.feeBps, 'feeBps');
    const feeFlatCents = normalizeFee(body.feeFlatCents, 'feeFlatCents');
    return this.admin.overrideFee({
      orgId,
      feeBps,
      feeFlatCents,
      actorUserId: req.principal!.userId,
      ip: clientIp(req),
    });
  }

  @Post('orgs/:orgId/connect/reset')
  @RequirePermissions(PERMISSIONS.CONNECT_RESET)
  resetConnect(@Param('orgId') orgId: string, @Req() req: RequestWithPrincipal) {
    return this.admin.resetConnect({
      orgId,
      actorUserId: req.principal!.userId,
      ip: clientIp(req),
    });
  }

  // Global maintenance-mode kill switch (9.6). GET reads current state; POST toggles it (audit-logged).
  @Get('maintenance')
  @RequirePermissions(PERMISSIONS.MAINTENANCE)
  getMaintenance() {
    return this.admin.getMaintenance();
  }

  @Post('maintenance')
  @RequirePermissions(PERMISSIONS.MAINTENANCE)
  setMaintenance(@Body() body: MaintenanceDto = {}, @Req() req: RequestWithPrincipal) {
    if (typeof body.enabled !== 'boolean') throw new BadRequestException('enabled must be a boolean');
    return this.admin.setMaintenance({
      enabled: body.enabled,
      note: body.note?.trim() || null,
      actorUserId: req.principal!.userId,
      ip: clientIp(req),
    });
  }

  // Dead-letter queue (9.6): list exhausted money/delivery jobs and replay one once its cause is
  // fixed. Replay re-enqueues via the transactional outbox and is audit-logged (INV-9).
  @Get('dead-letter')
  @RequirePermissions(PERMISSIONS.DLQ_VIEW)
  listDeadLetter(
    @Query('queue') queue?: string,
    @Query('resolved') resolved?: string,
    @Query('limit') limit?: string,
  ) {
    return this.admin.listDeadLetterJobs({
      queue: queue?.trim() || undefined,
      resolved: resolved == null ? undefined : resolved === 'true',
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Post('dead-letter/:id/replay')
  @RequirePermissions(PERMISSIONS.DLQ_REPLAY)
  replayDeadLetter(@Param('id') id: string, @Req() req: RequestWithPrincipal) {
    return this.admin.replayDeadLetter({
      id,
      actorUserId: req.principal!.userId,
      ip: clientIp(req),
    });
  }

  @Get('audit')
  @RequirePermissions(PERMISSIONS.AUDIT_VIEW)
  audit(
    @Query('organizationId') organizationId?: string,
    @Query('action') action?: string,
    @Query('actorUserId') actorUserId?: string,
    @Query('limit') limit?: string,
  ) {
    return this.admin.listAudit({
      organizationId,
      action,
      actorUserId,
      limit: limit ? Number(limit) : undefined,
    });
  }
}

function clientIp(req: RequestWithPrincipal): string | null {
  return req.ip ?? null /* de-spoofed via trust proxy (9.0a) */;
}

// Fee fields: omitted ⇒ leave as-is is NOT supported (PATCH sets the whole fee config); an
// explicit null clears the override (fall back to platform default), a number sets it. Money is
// integer minor units, server-validated (INV-5).
function normalizeFee(value: number | null | undefined, field: string): number | null {
  if (value == null) return null;
  if (!Number.isInteger(value) || value < 0) {
    throw new BadRequestException(`${field} must be a non-negative integer or null`);
  }
  return value;
}
