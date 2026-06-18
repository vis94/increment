import { Controller, Get, Req, UnauthorizedException } from '@nestjs/common';
import type { RequestWithPrincipal } from '../identity/auth.guard';
import { MeService } from './me.service';

// Buyer self-service (Phase 6, §4.2). The registered-attendee main-site surface — the caller acts
// on their OWN data, so these routes need authentication but no permission/org scope. No
// @RequirePermissions ⇒ the PermissionsGuard lets the request through; we require a principal here.
@Controller('me')
export class MeController {
  constructor(private readonly me: MeService) {}

  @Get('orders')
  orders(@Req() req: RequestWithPrincipal) {
    const p = req.principal;
    if (!p) throw new UnauthorizedException();
    return this.me.orders(p.userId);
  }
}
