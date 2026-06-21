import { Module } from '@nestjs/common';
import { ArtistSearchController, CatalogController, VenuesController } from './catalog.controller';
import { UploadsController } from './uploads.controller';
import { CatalogService } from './catalog.service';
import { CATALOG_PROVIDER } from './catalog-provider';
import { ARTIST_PROVIDER } from '../../shared/artists/artist-provider';
import { createArtistProvider } from '../../shared/artists/create-artist-provider';

// Catalog context (§4): event + ticket-type authoring and publish. Exposes CatalogService for
// in-context use (the controller) and binds it to the CATALOG_PROVIDER token so other modules
// (ordering) can read catalog data through the public seam only (HR-2). The ARTIST_PROVIDER seam
// (Spotify, env-gated) powers artist search + lineup enrichment.
@Module({
  controllers: [CatalogController, VenuesController, UploadsController, ArtistSearchController],
  providers: [
    CatalogService,
    { provide: CATALOG_PROVIDER, useExisting: CatalogService },
    { provide: ARTIST_PROVIDER, useFactory: createArtistProvider },
  ],
  exports: [CatalogService, CATALOG_PROVIDER],
})
export class CatalogModule {}
