import { BadRequestException, Body, Controller, Param, Post, Req } from '@nestjs/common';
import type { RequestWithPrincipal } from '../identity/auth.guard';
import { RequirePermissions } from '../identity/require-permissions.decorator';
import { PERMISSIONS } from '../identity/permissions';
import { OrderRefundService } from './refund.service';

interface RefundDto {
  amountCents?: number; // omitted ⇒ full remaining refund; server caps it (INV-5)
  reason?: string;
}

// Organizer self-serve refunds (Phase 5). Org-scoped: the :orgId path param is what the global
// PermissionsGuard checks refund:issue against (INV-3/INV-6); the service re-verifies the order
// belongs to that org. The acting user is recorded on the refund + the audit log (INV-9).
@Controller('orgs/:orgId/orders')
export class RefundController {
  constructor(private readonly refunds: OrderRefundService) {}

  @Post(':orderId/refund')
  @RequirePermissions(PERMISSIONS.REFUND_ISSUE)
  refund(
    @Param('orgId') orgId: string,
    @Param('orderId') orderId: string,
    @Body() body: RefundDto = {},
    @Req() req: RequestWithPrincipal,
  ) {
    if (body.amountCents != null && (!Number.isInteger(body.amountCents) || body.amountCents <= 0)) {
      throw new BadRequestException('amountCents must be a positive integer (cents)');
    }
    const ip = (req.headers['x-forwarded-for'] as string | undefined) ?? req.ip ?? null;
    return this.refunds.refundOrder({
      orgId,
      orderId,
      amountCents: body.amountCents,
      reason: body.reason,
      actorUserId: req.principal!.userId, // PermissionsGuard guarantees an authenticated principal
      ip,
    });
  }
}
