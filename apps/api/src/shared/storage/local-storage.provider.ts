import { mkdir, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import type { PutObject, StorageProvider } from './storage-provider';

// The dir local uploads are written to and served from (see main.ts useStaticAssets at /uploads).
export function localUploadsDir(): string {
  return process.env.STORAGE_LOCAL_DIR ?? path.join(process.cwd(), '.uploads');
}

function publicApiUrl(): string {
  return (process.env.PUBLIC_API_URL ?? `http://localhost:${process.env.PORT ?? 3000}`).replace(
    /\/+$/,
    '',
  );
}

// Dev/test storage: writes under localUploadsDir() and returns an absolute http URL (served by the
// API at /uploads) so the value drops straight into events.image_url exactly like a prod GCS URL.
export class LocalStorageProvider implements StorageProvider {
  async put({ key, data }: PutObject): Promise<{ url: string }> {
    const full = path.join(localUploadsDir(), key);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, data);
    return { url: `${publicApiUrl()}/uploads/${key}` };
  }
}
