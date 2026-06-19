import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { RequestWithPrincipal } from '../identity/auth.guard';
import { RequirePermissions } from '../identity/require-permissions.decorator';
import { PERMISSIONS } from '../identity/permissions';
import { SupportService } from './support.service';
import { DsarService } from './dsar.service';

interface RefundDto {
  amountCents?: number;
  reason?: string;
}

interface ImpersonateDto {
  userId?: string;
}

// Customer-support API (Phase 6, ADR-012). Platform-scoped: routes take NO :orgId, so the
// PermissionsGuard checks the support:* permission against the principal's platform permissions
// (held by support.agent + platform.admin) — org members are 403'd. Cross-tenant by design.
@Controller('support')
export class SupportController {
  constructor(
    private readonly support: SupportService,
    private readonly dsar: DsarService,
  ) {}

  @Get('orders')
  @RequirePermissions(PERMISSIONS.SUPPORT_LOOKUP)
  findOrders(@Query('query') query?: string) {
    return this.support.findOrders(query ?? '');
  }

  @Get('orders/:orderId')
  @RequirePermissions(PERMISSIONS.SUPPORT_LOOKUP)
  getOrder(@Param('orderId') orderId: string) {
    return this.support.getOrder(orderId);
  }

  @Get('users')
  @RequirePermissions(PERMISSIONS.SUPPORT_LOOKUP)
  findUser(@Query('email') email?: string) {
    if (!email) throw new BadRequestException('email is required');
    return this.support.findUser(email);
  }

  @Get('users/:userId')
  @RequirePermissions(PERMISSIONS.SUPPORT_LOOKUP)
  getUser(@Param('userId') userId: string) {
    return this.support.getUserAccount(userId);
  }

  @Post('orders/:orderId/refund')
  @RequirePermissions(PERMISSIONS.SUPPORT_REFUND)
  refund(
    @Param('orderId') orderId: string,
    @Body() body: RefundDto = {},
    @Req() req: RequestWithPrincipal,
  ) {
    if (body.amountCents != null && (!Number.isInteger(body.amountCents) || body.amountCents <= 0)) {
      throw new BadRequestException('amountCents must be a positive integer (cents)');
    }
    return this.support.refund({
      orderId,
      amountCents: body.amountCents,
      reason: body.reason,
      actorUserId: req.principal!.userId,
      ip: clientIp(req),
    });
  }

  @Post('orders/:orderId/resend')
  @RequirePermissions(PERMISSIONS.SUPPORT_REISSUE)
  resend(@Param('orderId') orderId: string, @Req() req: RequestWithPrincipal) {
    return this.support.resendConfirmation({
      orderId,
      actorUserId: req.principal!.userId,
      ip: clientIp(req),
    });
  }

  // GDPR/CCPA data-subject export — the user's PII across contexts.
  @Get('users/:userId/export')
  @RequirePermissions(PERMISSIONS.PII_EXPORT)
  exportUser(@Param('userId') userId: string, @Req() req: RequestWithPrincipal) {
    return this.dsar.exportUser({ userId, actorUserId: req.principal!.userId, ip: clientIp(req) });
  }

  // GDPR/CCPA right to erasure — anonymize in place (pii:erase, platform.admin only).
  @Post('users/:userId/erase')
  @RequirePermissions(PERMISSIONS.PII_ERASE)
  eraseUser(@Param('userId') userId: string, @Req() req: RequestWithPrincipal) {
    return this.dsar.eraseUser({ userId, actorUserId: req.principal!.userId, ip: clientIp(req) });
  }

  // Open a time-boxed impersonation grant. Returns a Bearer the agent uses to act as the target.
  @Post('impersonations')
  @RequirePermissions(PERMISSIONS.SUPPORT_IMPERSONATE)
  impersonate(@Body() body: ImpersonateDto = {}, @Req() req: RequestWithPrincipal) {
    if (!body.userId) throw new BadRequestException('userId is required');
    return this.support.startImpersonation({
      targetUserId: body.userId,
      actorUserId: req.principal!.userId,
      ip: clientIp(req),
    });
  }
}

function clientIp(req: RequestWithPrincipal): string | null {
  return (req.headers['x-forwarded-for'] as string | undefined) ?? req.ip ?? null;
}
