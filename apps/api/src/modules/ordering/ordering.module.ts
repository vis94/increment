import { Module } from '@nestjs/common';
import { SettlementModule } from '../settlement/settlement.module';
import { CatalogModule } from '../catalog/catalog.module';
import { MarketingModule } from '../marketing/marketing.module';
import { OrderingController } from './ordering.controller';
import { OrderingService } from './ordering.service';
import { RefundController } from './refund.controller';
import { OrderRefundService } from './refund.service';
import { ReportController } from './report.controller';
import { OrderReportingService } from './reporting.service';
import { MeController } from './me.controller';
import { MeService } from './me.service';

// Ordering context — the checkout saga, the contention-critical core (§7, ADR-001). Depends
// on the settlement seam for money movement and the catalog seam for pricing/event data (both
// one-directional; no cycle), and the marketing seam to capture consent/demographics/funnel at
// checkout (best-effort — never blocks a sale). The buyer (guest) resolution reuses identity's
// public service function directly.
@Module({
  imports: [SettlementModule, CatalogModule, MarketingModule],
  controllers: [OrderingController, RefundController, ReportController, MeController],
  providers: [OrderingService, OrderRefundService, OrderReportingService, MeService],
  // Export the refund + reporting services so the Phase 6 support surface can reuse them (a
  // support refund is the SAME settlement path as an organizer refund — ADR-012, HR-2).
  exports: [OrderingService, OrderRefundService, OrderReportingService],
})
export class OrderingModule {}
