import { Controller, Get, Req, UnauthorizedException } from '@nestjs/common';
import type { RequestWithPrincipal } from '../identity/auth.guard';
import { MeTicketsService } from './me-tickets.service';

// Buyer self-service tickets (Phase 6, §4.2) — the registered attendee's own issued tickets + QR.
// Auth-only (the caller's own data); no permission/org scope.
@Controller('me')
export class MeTicketsController {
  constructor(private readonly meTickets: MeTicketsService) {}

  @Get('tickets')
  tickets(@Req() req: RequestWithPrincipal) {
    const p = req.principal;
    if (!p) throw new UnauthorizedException();
    return this.meTickets.tickets(p.userId);
  }
}
