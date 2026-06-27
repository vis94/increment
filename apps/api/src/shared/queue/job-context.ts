import { randomUUID } from 'node:crypto';
import { runWithRequestId } from '../request-context';

// Phase 9.1 — HTTP→job correlation. pg-boss delivers only a job's `data` to its handler (no side
// metadata), so the outbox relay carries the originating request's correlation id INSIDE the payload
// under this reserved key. Handlers destructure their own fields and ignore it; the worker reads it
// here to open the job's logging scope. Keep this key out of business payloads.
export const CORRELATION_KEY = '__correlationId';

// Merge the correlation id into an outgoing job payload (relay side). No-op when there's no id.
export function withCorrelation(data: object, correlationId: string | null | undefined): object {
  return correlationId ? { ...data, [CORRELATION_KEY]: correlationId } : data;
}

// Read the propagated correlation id from a received payload, falling back to a fresh per-run id so
// EVERY job execution has a correlation id — even scheduled jobs or ones enqueued outside a request.
export function correlationFromData(data: unknown): string {
  const cid = (data as Record<string, unknown> | null | undefined)?.[CORRELATION_KEY];
  return typeof cid === 'string' ? cid : randomUUID();
}

// Run a worker job body inside the correlation scope derived from its payload (or a fresh id).
export function runWithJobCorrelation<T>(data: unknown, fn: () => Promise<T>): Promise<T> {
  return runWithRequestId(correlationFromData(data), fn);
}

// Drop the reserved key from a payload. Used at persistence boundaries (dead-letter capture) so the
// infra-only correlation id never lands in a durable, ops-/replay-visible business payload.
export function stripCorrelation(data: unknown): unknown {
  if (!data || typeof data !== 'object' || Array.isArray(data) || !(CORRELATION_KEY in data)) return data;
  const { [CORRELATION_KEY]: _drop, ...rest } = data as Record<string, unknown>;
  return rest;
}
