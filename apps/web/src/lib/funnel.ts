'use client';

// Client-side conversion-funnel capture (Phase 5 data-collection). Top-of-funnel client steps go
// to POST /api/funnel; the server stitches the lower-funnel (HOLD_CREATED/PAYMENT_STARTED/PURCHASED)
// from the same sessionId, which we attach to /holds and /orders. All best-effort: a failed beacon
// must never affect the buyer's flow, so every call swallows its errors.

const SESSION_KEY = 'inc_session_id';

// A stable per-browser session id, persisted so the pre-auth funnel (view → checkout → purchase)
// stitches together across page loads. Falls back to an in-memory id if storage is unavailable.
let memorySession: string | null = null;
export function getSessionId(): string {
  if (typeof window === 'undefined') return '';
  try {
    let id = window.localStorage.getItem(SESSION_KEY);
    if (!id) {
      id = crypto.randomUUID();
      window.localStorage.setItem(SESSION_KEY, id);
    }
    return id;
  } catch {
    if (!memorySession) memorySession = crypto.randomUUID();
    return memorySession;
  }
}

export type ClientFunnelStep = 'EVENT_VIEWED' | 'CHECKOUT_STARTED' | 'ABANDONED';

// Fire-and-forget a client funnel step. Uses sendBeacon when leaving the page (survives unload),
// else a keepalive fetch. Never throws.
export function trackFunnel(eventId: string, step: ClientFunnelStep, useBeacon = false): void {
  if (typeof window === 'undefined' || !eventId) return;
  const payload = JSON.stringify({ eventId, step, sessionId: getSessionId() });
  try {
    if (useBeacon && typeof navigator !== 'undefined' && navigator.sendBeacon) {
      navigator.sendBeacon('/api/funnel', new Blob([payload], { type: 'application/json' }));
      return;
    }
    void fetch('/api/funnel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true,
    }).catch(() => {});
  } catch {
    // best-effort only
  }
}
