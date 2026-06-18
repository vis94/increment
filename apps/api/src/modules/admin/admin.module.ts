import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';

// Platform-admin & trust tooling (Phase 6, ADR-012). An operational surface, NOT a data-owning
// bounded context: it holds no schema and acts on other contexts only through their provider
// functions (HR-2), recording every privileged action to the shared audit log (INV-9).
@Module({
  controllers: [AdminController],
  providers: [AdminService],
})
export class AdminModule {}
