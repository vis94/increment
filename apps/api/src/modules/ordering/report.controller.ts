import { Controller, Get, NotFoundException, Param, Query } from '@nestjs/common';
import { RequirePermissions } from '../identity/require-permissions.decorator';
import { PERMISSIONS } from '../identity/permissions';
import { OrderReportingService } from './reporting.service';

// Organizer reporting surface (Phase 5). Org-scoped (the global PermissionsGuard checks order:view
// against :orgId — INV-3/INV-6). Both routes accept an optional ?eventId= to scope to one event.
@Controller('orgs/:orgId')
export class ReportController {
  constructor(private readonly reporting: OrderReportingService) {}

  @Get('orders')
  @RequirePermissions(PERMISSIONS.ORDER_VIEW)
  listOrders(@Param('orgId') orgId: string, @Query('eventId') eventId?: string) {
    return this.reporting.listOrders(orgId, { eventId });
  }

  @Get('orders/:orderId')
  @RequirePermissions(PERMISSIONS.ORDER_VIEW)
  async orderDetail(@Param('orgId') orgId: string, @Param('orderId') orderId: string) {
    const detail = await this.reporting.getOrderDetail(orgId, orderId);
    if (!detail) throw new NotFoundException('order not found');
    return detail;
  }

  @Get('reports/sales')
  @RequirePermissions(PERMISSIONS.ORDER_VIEW)
  sales(@Param('orgId') orgId: string, @Query('eventId') eventId?: string) {
    return this.reporting.salesReport(orgId, { eventId });
  }

  // Tier-1 "Pulse" reporting: daily sales time-series + per-ticket-type sales (for charts).
  @Get('reports/timeseries')
  @RequirePermissions(PERMISSIONS.ORDER_VIEW)
  timeseries(
    @Param('orgId') orgId: string,
    @Query('eventId') eventId?: string,
    @Query('days') days?: string,
  ) {
    const parsed = days ? Number.parseInt(days, 10) : undefined;
    return this.reporting.getTimeSeries(orgId, {
      eventId,
      days: Number.isFinite(parsed) ? parsed : undefined,
    });
  }

  @Get('reports/ticket-type-sales')
  @RequirePermissions(PERMISSIONS.ORDER_VIEW)
  ticketTypeSales(@Param('orgId') orgId: string, @Query('eventId') eventId?: string) {
    return this.reporting.getTicketTypeSales(orgId, { eventId });
  }
}
