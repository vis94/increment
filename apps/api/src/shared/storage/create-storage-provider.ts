import { LocalStorageProvider } from './local-storage.provider';
import type { StorageProvider } from './storage-provider';

// Env-selection for object storage — GCS when GCS_BUCKET is set, else local disk (dev/tests),
// mirroring createTicketSigner. The GCS provider is required lazily so dev/tests don't load
// @google-cloud/storage unless it's actually selected.
export function createStorageProvider(): StorageProvider {
  if (process.env.GCS_BUCKET) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { GcsStorageProvider } = require('./gcs-storage.provider') as typeof import('./gcs-storage.provider');
    return new GcsStorageProvider();
  }
  return new LocalStorageProvider();
}
