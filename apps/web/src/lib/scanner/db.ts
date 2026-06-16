// Tiny IndexedDB wrapper for the offline scanner. Holds everything the scanner needs to admit
// at the gate with no network: the config (org/event/token), the cached JWKS + revocation list,
// a local redemption cache (first-scan-wins on THIS device), and a queue of offline scans to
// reconcile with the server on reconnect.
const DB_NAME = 'increment-scanner';
const VERSION = 1;

export interface ScannerConfig {
  orgId: string;
  eventId: string;
  token: string; // scan access token (Bearer)
}
export interface CachedKey {
  kid: string;
  x: string;
}
export interface LocalRedemption {
  ticketId: string;
  scannedAt: string;
  device?: string;
}
export interface PendingScan {
  id?: number;
  token: string;
  ticketId: string;
  scannedAt: string;
  device?: string;
}

type StoreName = 'meta' | 'redemptions' | 'pending';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
      if (!db.objectStoreNames.contains('redemptions')) db.createObjectStore('redemptions', { keyPath: 'ticketId' });
      if (!db.objectStoreNames.contains('pending')) db.createObjectStore('pending', { keyPath: 'id', autoIncrement: true });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx<T>(store: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = fn(t.objectStore(store));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

// ── meta (key/value) ──
export const getConfig = () => tx<ScannerConfig | undefined>('meta', 'readonly', (s) => s.get('config'));
export const setConfig = (c: ScannerConfig) => tx('meta', 'readwrite', (s) => s.put(c, 'config'));
export const getKeys = () => tx<CachedKey[] | undefined>('meta', 'readonly', (s) => s.get('jwks'));
export const setKeys = (keys: CachedKey[]) => tx('meta', 'readwrite', (s) => s.put(keys, 'jwks'));
export const getRevocations = () => tx<string[] | undefined>('meta', 'readonly', (s) => s.get('revocations'));
export const setRevocations = (ids: string[]) => tx('meta', 'readwrite', (s) => s.put(ids, 'revocations'));

// ── redemptions (local first-scan-wins cache) ──
export const getRedemption = (ticketId: string) =>
  tx<LocalRedemption | undefined>('redemptions', 'readonly', (s) => s.get(ticketId));
export const putRedemption = (r: LocalRedemption) => tx('redemptions', 'readwrite', (s) => s.put(r));

// ── pending (offline scans to reconcile) ──
export const enqueuePending = (p: PendingScan) => tx('pending', 'readwrite', (s) => s.add(p));
export const allPending = () => tx<PendingScan[]>('pending', 'readonly', (s) => s.getAll());
export const clearPending = () => tx('pending', 'readwrite', (s) => s.clear());
