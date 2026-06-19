import { Module } from '@nestjs/common';
import { OrderingModule } from '../ordering/ordering.module';
import { IdentityModule } from '../identity/identity.module';
import { SupportController } from './support.controller';
import { SupportService } from './support.service';
import { DsarService } from './dsar.service';

// Customer-support tooling (Phase 6, ADR-012). An operational surface that owns no schema: it
// reuses ordering's reporting + refund services (HR-2) for cross-tenant lookup and the same
// settlement refund path organizers use, and audit-logs every privileged action (INV-9).
@Module({
  imports: [OrderingModule, IdentityModule],
  controllers: [SupportController],
  providers: [SupportService, DsarService],
})
export class SupportModule {}
