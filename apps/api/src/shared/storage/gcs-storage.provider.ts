import { Storage } from '@google-cloud/storage';
import type { PutObject, StorageProvider } from './storage-provider';

// Prod storage: uploads to a GCS bucket and returns the object's public URL. Requires GCS_BUCKET
// (plus standard GOOGLE_APPLICATION_CREDENTIALS — the same service-account path KMS uses). The
// bucket must allow public object reads (uniform bucket-level access + allUsers:objectViewer, or a
// public prefix). Lazily constructed via create-storage-provider so @google-cloud/storage is only
// loaded when actually selected.
export class GcsStorageProvider implements StorageProvider {
  private readonly storage = new Storage();
  private readonly bucketName = process.env.GCS_BUCKET!;

  async put({ key, data, contentType }: PutObject): Promise<{ url: string }> {
    await this.storage.bucket(this.bucketName).file(key).save(data, {
      contentType,
      resumable: false,
      metadata: { cacheControl: 'public, max-age=31536000, immutable' },
    });
    const base =
      process.env.GCS_PUBLIC_BASE_URL?.replace(/\/+$/, '') ??
      `https://storage.googleapis.com/${this.bucketName}`;
    return { url: `${base}/${key}` };
  }
}
