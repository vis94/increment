import { Controller, Get, Param, Query } from '@nestjs/common';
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

  @Get('reports/sales')
  @RequirePermissions(PERMISSIONS.ORDER_VIEW)
  sales(@Param('orgId') orgId: string, @Query('eventId') eventId?: string) {
    return this.reporting.salesReport(orgId, { eventId });
  }
}
