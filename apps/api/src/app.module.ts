import { Module, ValidationPipe } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_PIPE } from '@nestjs/core';
import { AllExceptionsFilter } from './shared/all-exceptions.filter';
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
    // Consistent error envelope + no stack/PII leakage to clients (Phase 9.0).
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    // Global input validation/transform (Phase 9.0). `whitelist` strips unknown props once a
    // route uses a class-validator DTO; it's a no-op for the existing inline-typed bodies, so
    // this is safe to enable now and DTOs are adopted incrementally. `forbidNonWhitelisted` is
    // deliberately NOT set yet — flip it on once every endpoint has a DTO.
    {
      provide: APP_PIPE,
      useValue: new ValidationPipe({ transform: true, whitelist: true }),
    },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
  ],
})
export class AppModule {}
