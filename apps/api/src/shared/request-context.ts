import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { Request, RequestHandler } from 'express';

// Phase 9.0 — per-request context (INV-9 forensics). Carries the de-spoofed client IP + user-agent
// for the lifetime of a request via AsyncLocalStorage, so cross-cutting writers (recordAudit) can
// attribute a privileged action to its origin WITHOUT threading the request object through every
// service. Worker/system actions run outside a request (no store → null), which is correct.
//
// Phase 9.1 — also carries a correlation/request id. Every log line emitted while serving a request
// is stamped with it (shared/logger.ts), it's echoed on the `x-request-id` response header, and it
// appears in the error envelope + Sentry — so a single id ties a client report, the access log, and
// every downstream log/error together.
export interface RequestContext {
  requestId: string;
  ip: string | null;
  userAgent: string | null;
}

const storage = new AsyncLocalStorage<RequestContext>();

export function getRequestContext(): RequestContext | undefined {
  return storage.getStore();
}

// Convenience accessor for the current correlation id (undefined outside a request scope).
export function getRequestId(): string | undefined {
  return storage.getStore()?.requestId;
}

// Open an ALS scope carrying a given correlation id, with no HTTP origin (ip/UA null). Used by the
// worker (9.1) to run a job under the correlation id propagated from the originating request, so the
// job's logs share that id. Anything the job enqueues in turn (getRequestId) inherits it, carrying
// correlation down a whole HTTP→job→job chain.
export function runWithRequestId<T>(requestId: string, fn: () => T): T {
  return storage.run({ requestId, ip: null, userAgent: null }, fn);
}

const REQUEST_ID_HEADER = 'x-request-id';
// An inbound id (set by an upstream edge/load-balancer) is honored so correlation spans the whole
// hop, but only if it's sane — the anchored charset/length bound blocks newline/CR/oversize log
// injection. NOTE: this id is used for log/error CORRELATION only, never for authz or audit identity
// (those use the authenticated principal + de-spoofed ip/UA). Until the edge + locked origin land
// (9.0, deferred), a client can reach the origin directly and forge/reuse a (valid-looking) id, so
// treat correlation grouping as best-effort, not trustworthy, for now.
const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{1,128}$/;

function resolveRequestId(req: Request): string {
  const raw = req.headers[REQUEST_ID_HEADER];
  const candidate = Array.isArray(raw) ? raw[0] : raw;
  return candidate && SAFE_REQUEST_ID.test(candidate) ? candidate : randomUUID();
}

// Extract origin metadata from a request. `req.ip` is the real client because `trust proxy` is set
// in configureHardening (9.0a) — prefer it over the raw X-Forwarded-For header, which a client can
// spoof by prepending entries.
export function clientContext(req: Request): RequestContext {
  return {
    requestId: resolveRequestId(req),
    ip: req.ip ?? null,
    userAgent: req.headers['user-agent'] ?? null,
  };
}

// Express middleware: open an ALS scope holding the request's context for everything downstream
// (guards, controller, services, recordAudit, the logger). Registered in main.ts after
// configureHardening so `trust proxy` is already applied when we read req.ip. The resolved
// correlation id is echoed on the response so the caller (and the edge) can quote it.
export const requestContextMiddleware: RequestHandler = (req, res, next) => {
  const ctx = clientContext(req);
  res.setHeader(REQUEST_ID_HEADER, ctx.requestId);
  storage.run(ctx, () => next());
};
