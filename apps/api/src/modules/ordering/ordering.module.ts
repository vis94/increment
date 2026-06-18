import { Module } from '@nestjs/common';
import { SettlementModule } from '../settlement/settlement.module';
import { CatalogModule } from '../catalog/catalog.module';
import { MarketingModule } from '../marketing/marketing.module';
import { OrderingController } from './ordering.controller';
import { OrderingService } from './ordering.service';

// Ordering context — the checkout saga, the contention-critical core (§7, ADR-001). Depends
// on the settlement seam for money movement and the catalog seam for pricing/event data (both
// one-directional; no cycle), and the marketing seam to capture consent/demographics/funnel at
// checkout (best-effort — never blocks a sale). The buyer (guest) resolution reuses identity's
// public service function directly.
@Module({
  imports: [SettlementModule, CatalogModule, MarketingModule],
  controllers: [OrderingController],
  providers: [OrderingService],
  exports: [OrderingService],
})
export class OrderingModule {}
