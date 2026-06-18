import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import type { RequestWithPrincipal } from './auth.guard';
import { RequirePermissions } from './require-permissions.decorator';
import { PERMISSIONS } from './permissions';
import { INVITABLE_ORG_ROLES } from './roles';
import { InvitationsService } from './invitations.service';

interface CreateInvitationDto {
  email?: string;
  role?: string; // role key — must be an invitable org role (not owner)
}

// Organizer team management (Phase 6). An org member with org:manage_members invites teammates to
// a role; the invitee claims via the token (the accept route below). Org-scoped: the guard checks
// the permission against :orgId (INV-3/INV-6).
@Controller()
export class InvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  @Post('orgs/:orgId/invitations')
  @RequirePermissions(PERMISSIONS.ORG_MANAGE_MEMBERS)
  create(
    @Param('orgId') orgId: string,
    @Body() body: CreateInvitationDto = {},
    @Req() req: RequestWithPrincipal,
  ) {
    const role = body.role ?? '';
    if (!INVITABLE_ORG_ROLES.includes(role)) {
      throw new BadRequestException(`role must be one of: ${INVITABLE_ORG_ROLES.join(', ')}`);
    }
    return this.invitations.createInvitation({
      organizationId: orgId,
      email: body.email ?? '',
      roleKey: role,
      invitedByUserId: req.principal!.userId,
      actorType: 'USER',
      ip: clientIp(req),
    });
  }

  @Get('orgs/:orgId/invitations')
  @RequirePermissions(PERMISSIONS.ORG_MANAGE_MEMBERS)
  list(@Param('orgId') orgId: string) {
    return this.invitations.listInvitations(orgId);
  }

  @Delete('orgs/:orgId/invitations/:invitationId')
  @RequirePermissions(PERMISSIONS.ORG_MANAGE_MEMBERS)
  revoke(
    @Param('orgId') orgId: string,
    @Param('invitationId') invitationId: string,
    @Req() req: RequestWithPrincipal,
  ) {
    return this.invitations.revokeInvitation({
      organizationId: orgId,
      invitationId,
      actorUserId: req.principal!.userId,
      actorType: 'USER',
      ip: clientIp(req),
    });
  }

  // Claim an invitation. Authorization is the token + the authenticated email match (done in the
  // service), NOT a permission — the invitee is not yet a member. Requires a logged-in user so we
  // know who to bind the membership to (the AuthGuard has already run claim/merge by email, §4.2).
  @Post('invitations/accept')
  accept(@Body() body: { token?: string } = {}, @Req() req: RequestWithPrincipal) {
    const p = req.principal;
    if (!p) throw new UnauthorizedException();
    return this.invitations.acceptInvitation({
      token: body.token ?? '',
      userId: p.userId,
      userEmail: p.email,
    });
  }
}

function clientIp(req: RequestWithPrincipal): string | null {
  return (req.headers['x-forwarded-for'] as string | undefined) ?? req.ip ?? null;
}
