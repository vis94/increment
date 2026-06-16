// Service worker for the door scanner PWA — provides the offline app shell so the scanner keeps
// working with no network. Strategy: cache-first with background refresh for same-origin GETs;
// API calls (/api/*) are NEVER cached (they must hit the network; the app handles offline by
// verifying tokens locally and queueing scans in IndexedDB).
const CACHE = 'increment-scanner-v1';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return; // always go to network for API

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
