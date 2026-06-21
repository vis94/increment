'use client';

import { useEffect } from 'react';

// The door scanner is the only part of the app that uses a service worker. Historically it
// registered at /sw.js with ROOT scope, so that SW controlled — and cache-served — the WHOLE site,
// which could hand users STALE pages everywhere. Mounted on the non-scanner surfaces, this guard
// unregisters any root-scoped SW and clears its caches once, so the main app is always served fresh
// (the scanner re-registers a /scan-scoped SW just for itself).
export function ServiceWorkerGuard() {
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker
      .getRegistrations()
      .then((regs) => {
        const broad = regs.filter((r) => {
          try {
            return new URL(r.scope).pathname === '/';
          } catch {
            return false;
          }
        });
        if (broad.length === 0) return;
        void Promise.all(broad.map((r) => r.unregister())).then(async () => {
          if ('caches' in window) {
            const keys = await caches.keys();
            await Promise.all(keys.map((k) => caches.delete(k)));
          }
          // Reload once (guarded) so this page is re-fetched fresh from the network.
          try {
            const KEY = 'inc_sw_reset';
            if (!sessionStorage.getItem(KEY)) {
              sessionStorage.setItem(KEY, '1');
              window.location.reload();
            }
          } catch {
            /* sessionStorage unavailable — skip the reload */
          }
        });
      })
      .catch(() => {});
  }, []);
  return null;
}
