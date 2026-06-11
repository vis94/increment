import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { DB } from '../../db/db.module';
import type { Db } from '../../db/client';
import type { RequestWithPrincipal } from './auth.guard';
import { createOrganizationWithOwner } from './org.service';
import { RequirePermissions } from './require-permissions.decorator';
import { PERMISSIONS } from './permissions';

@Controller()
export class IdentityController {
  constructor(@Inject(DB) private readonly db: Db) {}

  // Authenticated: who am I + which orgs do I belong to.
  @Get('me')
  me(@Req() req: RequestWithPrincipal) {
    const p = req.principal;
    if (!p) throw new UnauthorizedException();
    return {
      userId: p.userId,
      email: p.email,
      isPlatformAdmin: p.isPlatformAdmin,
      organizations: Object.keys(p.memberships),
    };
  }

  // Self-serve org signup — the caller becomes org.owner.
  @Post('orgs')
  async createOrg(@Req() req: RequestWithPrincipal, @Body() body: { name?: string; slug?: string }) {
    const p = req.principal;
    if (!p) throw new UnauthorizedException();
    if (!body?.name || !body?.slug) throw new BadRequestException('name and slug are required');
    return createOrganizationWithOwner(this.db, {
      name: body.name,
      slug: body.slug,
      ownerUserId: p.userId,
    });
  }

  // Sample protected, tenant-scoped endpoint. The guard requires order:view IN :orgId —
  // a member of another org (or anonymous) is rejected (INV-3/INV-6).
  @Get('orgs/:orgId/dashboard')
  @RequirePermissions(PERMISSIONS.ORDER_VIEW)
  orgDashboard(@Param('orgId') orgId: string) {
    return { orgId, ok: true };
  }
}
