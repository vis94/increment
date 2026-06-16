// Offline-first scan orchestration. The scanner admits at the gate using only cached data
// (JWKS + revocation list + local redemption cache), then reconciles with the server when
// online. The server stays the source of truth (INV-8): if it reports a DUPLICATE we scanned
// optimistically, we surface the server's verdict.
import {
  allPending,
  clearPending,
  enqueuePending,
  getKeys,
  getRedemption,
  getRevocations,
  putRedemption,
  setKeys,
  setRevocations,
  type ScannerConfig,
} from './db';
import { parseToken, verifyToken } from './verify';

export type ScanResult = 'ADMITTED' | 'DUPLICATE' | 'REVOKED' | 'INVALID';

export interface ScanOutcome {
  result: ScanResult;
  ticketId: string | null;
  detail?: string;
  online: boolean;
}

function authHeaders(cfg: ScannerConfig): HeadersInit {
  return { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.token}` };
}

// Pull the verification keys + revocation list for offline use. Best-effort: failures leave the
// previously-cached data in place so a flaky network never blinds the gate.
export async function syncDown(cfg: ScannerConfig): Promise<{ keys: number; revoked: number }> {
  let keys = (await getKeys())?.length ?? 0;
  let revoked = (await getRevocations())?.length ?? 0;
  try {
    const res = await fetch(`/api/events/${cfg.eventId}/jwks`);
    if (res.ok) {
      const j = (await res.json()) as { keys: Array<{ kid: string; x: string }> };
      await setKeys(j.keys.map((k) => ({ kid: k.kid, x: k.x })));
      keys = j.keys.length;
    }
  } catch {
    /* keep cached keys */
  }
  try {
    const res = await fetch(`/api/orgs/${cfg.orgId}/events/${cfg.eventId}/revocations`, { headers: authHeaders(cfg) });
    if (res.ok) {
      const j = (await res.json()) as { revoked: Array<{ ticketId: string }> };
      await setRevocations(j.revoked.map((r) => r.ticketId));
      revoked = j.revoked.length;
    }
  } catch {
    /* keep cached revocations */
  }
  return { keys, revoked };
}

// Reconcile queued offline scans with the server (first-scan-wins resolved server-side).
export async function flushPending(cfg: ScannerConfig): Promise<{ reconciled: number }> {
  const pending = await allPending();
  if (pending.length === 0) return { reconciled: 0 };
  const res = await fetch(`/api/orgs/${cfg.orgId}/events/${cfg.eventId}/scan/reconcile`, {
    method: 'POST',
    headers: authHeaders(cfg),
    body: JSON.stringify({ scans: pending.map((p) => ({ token: p.token, scannedAt: p.scannedAt, device: p.device })) }),
  });
  if (!res.ok) return { reconciled: 0 };
  await clearPending();
  return { reconciled: pending.length };
}

// The core decision for one scanned QR. Verifies offline, applies the local first-scan-wins
// cache, then confirms with the server when online (queueing the scan otherwise).
export async function handleScan(rawToken: string, cfg: ScannerConfig, device: string): Promise<ScanOutcome> {
  const parsed = parseToken(rawToken);
  if (!parsed) return { result: 'INVALID', ticketId: null, detail: 'unreadable code', online: navigator.onLine };

  const keys = (await getKeys()) ?? [];
  const key = keys.find((k) => k.kid === parsed.kid);
  if (!key) return { result: 'INVALID', ticketId: null, detail: 'unknown signing key — sync online', online: navigator.onLine };
  if (!(await verifyToken(parsed, key.x)))
    return { result: 'INVALID', ticketId: null, detail: 'bad signature', online: navigator.onLine };
  if (parsed.payload.event_id !== cfg.eventId)
    return { result: 'INVALID', ticketId: parsed.payload.ticket_id, detail: 'ticket is for another event', online: navigator.onLine };

  const ticketId = parsed.payload.ticket_id;
  const revoked = (await getRevocations()) ?? [];
  if (revoked.includes(ticketId)) return { result: 'REVOKED', ticketId, online: navigator.onLine };

  const prior = await getRedemption(ticketId);
  if (prior)
    return {
      result: 'DUPLICATE',
      ticketId,
      detail: `already scanned here at ${new Date(prior.scannedAt).toLocaleTimeString()}`,
      online: navigator.onLine,
    };

  const scannedAt = new Date().toISOString();
  await putRedemption({ ticketId, scannedAt, device }); // claim locally (first-scan-wins on this device)

  if (navigator.onLine) {
    try {
      const res = await fetch(`/api/orgs/${cfg.orgId}/events/${cfg.eventId}/scan`, {
        method: 'POST',
        headers: authHeaders(cfg),
        body: JSON.stringify({ token: rawToken, device }),
      });
      if (res.ok) {
        const j = (await res.json()) as { result: ScanResult };
        return { result: j.result, ticketId, online: true };
      }
    } catch {
      /* fall through to offline queue */
    }
  }

  await enqueuePending({ token: rawToken, ticketId, scannedAt, device });
  return { result: 'ADMITTED', ticketId, detail: 'offline — will sync', online: false };
}
