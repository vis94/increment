import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { DB } from '../../db/db.module';
import type { Db } from '../../db/client';
import type { RequestWithPrincipal } from './auth.guard';
import {
  createOrganizationWithOwner,
  getProfile,
  getPublicOrganizationsByIds,
  listOrgMembers,
  updateProfile,
} from './org.service';
import { RequirePermissions } from './require-permissions.decorator';
import { PERMISSIONS } from './permissions';

@Controller()
export class IdentityController {
  constructor(@Inject(DB) private readonly db: Db) {}

  // Authenticated: who am I + which orgs do I belong to (with display names for the dashboard).
  @Get('me')
  async me(@Req() req: RequestWithPrincipal) {
    const p = req.principal;
    if (!p) throw new UnauthorizedException();
    const organizations = await getPublicOrganizationsByIds(this.db, Object.keys(p.memberships));
    return {
      userId: p.userId,
      email: p.email,
      isPlatformAdmin: p.isPlatformAdmin,
      organizations, // [{ id, name, slug }]
    };
  }

  // Registered-attendee profile + preference center (Phase 6, §4.2). Self data — auth-only.
  @Get('me/profile')
  async getProfile(@Req() req: RequestWithPrincipal) {
    const p = req.principal;
    if (!p) throw new UnauthorizedException();
    const profile = await getProfile(this.db, p.userId);
    if (!profile) throw new UnauthorizedException();
    return profile;
  }

  @Patch('me/profile')
  async updateProfile(
    @Req() req: RequestWithPrincipal,
    @Body()
    body: {
      name?: string | null;
      phone?: string | null;
      dateOfBirth?: string | null;
      gender?: string | null;
      marketingConsent?: boolean;
    } = {},
  ) {
    const p = req.principal;
    if (!p) throw new UnauthorizedException();
    if (body.marketingConsent !== undefined && typeof body.marketingConsent !== 'boolean') {
      throw new BadRequestException('marketingConsent must be a boolean');
    }
    // updateProfile validates dateOfBirth (real past date, age 13–120) and gender (enum).
    return updateProfile(this.db, p.userId, {
      name: body.name,
      phone: body.phone,
      dateOfBirth: body.dateOfBirth,
      gender: body.gender,
      marketingConsent: body.marketingConsent,
    });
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

  // Accepted team members of an org (the Studio Team panel pairs this with pending invitations).
  // org-scoped; gated on org:manage_members like the invitations endpoints.
  @Get('orgs/:orgId/members')
  @RequirePermissions(PERMISSIONS.ORG_MANAGE_MEMBERS)
  members(@Param('orgId') orgId: string) {
    return listOrgMembers(this.db, orgId);
  }
}
