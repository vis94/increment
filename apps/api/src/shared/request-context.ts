import { AsyncLocalStorage } from 'node:async_hooks';
import type { Request, RequestHandler } from 'express';

// Phase 9.0 — per-request context (INV-9 forensics). Carries the de-spoofed client IP + user-agent
// for the lifetime of a request via AsyncLocalStorage, so cross-cutting writers (recordAudit) can
// attribute a privileged action to its origin WITHOUT threading the request object through every
// service. Worker/system actions run outside a request (no store → null), which is correct.
// This is also the seam where a correlation/request id will live in 9.1.
export interface RequestContext {
  ip: string | null;
  userAgent: string | null;
}

const storage = new AsyncLocalStorage<RequestContext>();

export function getRequestContext(): RequestContext | undefined {
  return storage.getStore();
}

// Extract origin metadata from a request. `req.ip` is the real client because `trust proxy` is set
// in configureHardening (9.0a) — prefer it over the raw X-Forwarded-For header, which a client can
// spoof by prepending entries.
export function clientContext(req: Request): RequestContext {
  return {
    ip: req.ip ?? null,
    userAgent: req.headers['user-agent'] ?? null,
  };
}

// Express middleware: open an ALS scope holding the request's context for everything downstream
// (guards, controller, services, recordAudit). Registered in main.ts after configureHardening so
// `trust proxy` is already applied when we read req.ip.
export const requestContextMiddleware: RequestHandler = (req, _res, next) => {
  storage.run(clientContext(req), () => next());
};
