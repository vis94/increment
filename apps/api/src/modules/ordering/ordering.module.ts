import { Module } from '@nestjs/common';
import { SettlementModule } from '../settlement/settlement.module';
import { OrderingController } from './ordering.controller';
import { OrderingService } from './ordering.service';

// Ordering context — the checkout saga, the contention-critical core (§7, ADR-001). Depends
// on the settlement seam for money movement (one direction; no cycle). The buyer (guest)
// resolution reuses identity's public service function directly.
@Module({
  imports: [SettlementModule],
  controllers: [OrderingController],
  providers: [OrderingService],
  exports: [OrderingService],
})
export class OrderingModule {}
