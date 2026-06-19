// Object-storage seam (mirrors the SettlementProvider / TicketSigner pattern): everything that
// needs to store a file (event posters today; org logos etc. later) talks to this interface.
// GCS in prod (GcsStorageProvider), local disk in dev/tests (LocalStorageProvider), selected by
// env in create-storage-provider.ts. Bytes never trust the client for the key — callers mint it.

export const STORAGE_PROVIDER = Symbol('STORAGE_PROVIDER');

export interface PutObject {
  key: string; // server-generated path, e.g. events/<orgId>/<uuid>.jpg (never client-controlled)
  data: Buffer;
  contentType: string;
}

export interface StorageProvider {
  /** Store `data` at `key`; resolve to a public URL that can be persisted (events.image_url). */
  put(obj: PutObject): Promise<{ url: string }>;
}
