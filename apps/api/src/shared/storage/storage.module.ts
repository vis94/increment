import { Global, Module } from '@nestjs/common';
import { STORAGE_PROVIDER } from './storage-provider';
import { createStorageProvider } from './create-storage-provider';

// Global so any module (catalog's uploads controller today) can inject STORAGE_PROVIDER without
// re-importing. The concrete provider is env-selected at construction (GCS vs local disk).
@Global()
@Module({
  providers: [{ provide: STORAGE_PROVIDER, useFactory: createStorageProvider }],
  exports: [STORAGE_PROVIDER],
})
export class StorageModule {}
