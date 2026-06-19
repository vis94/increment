import { Module } from '@nestjs/common';
import { CatalogController, VenuesController } from './catalog.controller';
import { UploadsController } from './uploads.controller';
import { CatalogService } from './catalog.service';
import { CATALOG_PROVIDER } from './catalog-provider';

// Catalog context (§4): event + ticket-type authoring and publish. Exposes CatalogService for
// in-context use (the controller) and binds it to the CATALOG_PROVIDER token so other modules
// (ordering) can read catalog data through the public seam only (HR-2).
@Module({
  controllers: [CatalogController, VenuesController, UploadsController],
  providers: [CatalogService, { provide: CATALOG_PROVIDER, useExisting: CatalogService }],
  exports: [CatalogService, CATALOG_PROVIDER],
})
export class CatalogModule {}
