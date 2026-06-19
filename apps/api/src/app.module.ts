import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { StorageModule } from './shared/storage/storage.module';
import { DbModule } from './db/db.module';
import { HealthModule } from './modules/health/health.module';
import { IdentityModule } from './modules/identity/identity.module';
import { CatalogModule } from './modules/catalog/catalog.module';
import { DiscoveryModule } from './modules/discovery/discovery.module';
import { OrderingModule } from './modules/ordering/ordering.module';
import { FulfillmentModule } from './modules/fulfillment/fulfillment.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { MarketingModule } from './modules/marketing/marketing.module';
import { AdminModule } from './modules/admin/admin.module';
import { SupportModule } from './modules/support/support.module';
import { AuthGuard } from './modules/identity/auth.guard';
import { PermissionsGuard } from './modules/identity/permissions.guard';

// Root module. Feature modules map 1:1 to bounded contexts (docs/architecture.md §4) and
// may only depend on another module's public provider, never its internals (HR-2).
//
// Global guards run in order: AuthGuard populates request.principal from a verified
// session, then PermissionsGuard enforces @RequirePermissions (INV-6) within the route's
// org scope (INV-3).
@Module({
  imports: [
    StorageModule,
    DbModule,
    HealthModule,
    IdentityModule,
    CatalogModule,
    DiscoveryModule,
    OrderingModule,
    FulfillmentModule,
    NotificationsModule,
    MarketingModule,
    AdminModule,
    SupportModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
  ],
})
export class AppModule {}
