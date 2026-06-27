import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { outbox } from '../../db/schema/outbox';
import { getRequestId } from '../request-context';
import { withCorrelation } from './job-context';
import type { JobName, Queue } from './queue';

type AnyDb = PgDatabase<any, any, any>;

// ─── Transactional enqueue (HR-6) ────────────────────────────────────────────
// Insert a job into the outbox INSIDE a domain transaction (pass the `tx` handle). The job
// is invisible until the transaction commits and is guaranteed to survive if it does — so a
// state write (e.g. order → PAID) and its follow-up work (issue-tickets) are atomic. No
// queue driver is imported here; the relay below moves rows into the actual Queue.
//
// 9.1 — capture the active correlation id so the resulting worker job logs tie back to the
// originating request (the relay carries it into the job payload). NULL outside a request scope.
export async function enqueueInTx<T extends object>(tx: AnyDb, job: JobName, data: T): Promise<void> {
  await tx.insert(outbox).values({ job, data, correlationId: getRequestId() ?? null });
}

// ─── Relay (worker) ──────────────────────────────────────────────────────────
// Drains committed-but-unsent outbox rows into the Queue, at-least-once. Each row is claimed
// with FOR UPDATE SKIP LOCKED so multiple worker instances never double-claim; `sent_at` is
// committed only after the enqueue succeeds, so a crash mid-drain just retries the row.
// (Downstream jobs are idempotent — F11 — so an occasional duplicate enqueue is harmless.)
export async function drainOutbox(db: AnyDb, queue: Queue, limit = 100): Promise<{ sent: number }> {
  return db.transaction(async (tx) => {
    const claimed = await tx
      .select({ id: outbox.id, job: outbox.job, data: outbox.data, correlationId: outbox.correlationId })
      .from(outbox)
      .where(isNull(outbox.sentAt))
      .orderBy(asc(outbox.createdAt))
      .limit(limit)
      .for('update', { skipLocked: true });

    for (const row of claimed) {
      // Carry the originating request's correlation id into the job payload (9.1) so the worker can
      // resume logging under it.
      await queue.send(row.job as JobName, withCorrelation(row.data as object, row.correlationId));
      await tx.update(outbox).set({ sentAt: sql`now()` }).where(eq(outbox.id, row.id));
    }
    return { sent: claimed.length };
  });
}

// Best-effort helper kept for symmetry with potential cleanup jobs (sent rows can be pruned
// by a retention task later). Exported so tests can assert the pending backlog.
export async function pendingOutboxCount(db: AnyDb): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(outbox)
    .where(and(isNull(outbox.sentAt)));
  return row?.n ?? 0;
}
