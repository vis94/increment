import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module';
import { DiscoveryController } from './discovery.controller';
import { DiscoveryService } from './discovery.service';

// Discovery context (§4): public, read-optimized event pages. Depends on the catalog read seam
// (CATALOG_PROVIDER) and reuses identity's + ordering's public read functions directly. Owns no
// tables — a pre-drawn extraction candidate (ADR-001).
@Module({
  imports: [CatalogModule],
  controllers: [DiscoveryController],
  providers: [DiscoveryService],
})
export class DiscoveryModule {}
