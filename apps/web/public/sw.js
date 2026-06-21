// Service worker for the door scanner PWA — provides the offline app shell so the scanner keeps
// working with no network. It is registered ONLY by the scanner (/scan), scoped to /scan.
//
// Strategy (important — a previous cache-first-for-everything version served STALE pages across the
// whole app):
//   • Page navigations → NETWORK-FIRST: always fetch the freshest page when online; fall back to
//     cache only when offline (so the scanner shell still loads at a venue with no signal).
//   • Static assets (content-hashed /_next/static, icons) → cache-first with background refresh
//     (safe: filenames change per build, so cached copies are never stale).
//   • /api/* → never cached (network only; offline scanning uses local token verify + IndexedDB).
const CACHE = 'increment-scanner-v2';

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) =>
  event.waitUntil(
    (async () => {
      // Drop caches from older versions (including the v1 whole-app cache).
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  ),
);

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return; // always go to network for API

  // Network-first for navigations so the app is never stale online.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) caches.open(CACHE).then((c) => c.put(req, res.clone()));
          return res;
        })
        .catch(async () => (await caches.match(req)) || (await caches.match('/scan'))),
    );
    return;
  }

  // Cache-first for static, content-hashed assets.
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(req);
      const network = fetch(req)
        .then((res) => {
          if (res && res.ok) cache.put(req, res.clone());
          return res;
        })
        .catch(() => cached);
      return cached || network;
    }),
  );
});
