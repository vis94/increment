import { pgTable, uuid, text, jsonb, timestamp, index } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { timestamps } from './_helpers';

// ─── Transactional outbox (HR-6) ─────────────────────────────────────────────
// Infrastructure, not a bounded context. A domain transition that must trigger
// cross-context follow-up work (e.g. order → PAID ⇒ issue-tickets + send-confirmation)
// inserts a row HERE in the SAME transaction as the state write. A relay in the worker
// drains pending rows into the Queue (pg-boss today) and stamps sent_at.
//
// Why an outbox and not a direct enqueue: pg-boss can't enqueue inside an external
// Drizzle transaction, so a crash between the DB commit and the enqueue would lose the
// job. The outbox makes "state changed" and "work scheduled" atomic, and keeps the Queue
// seam swappable (pg-boss → BullMQ) — the domain code never imports the queue driver.
export const outbox = pgTable(
  'outbox',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    job: text('job').notNull(), // JobName (queue.ts)
    data: jsonb('data').notNull(),
    // 9.1 — the correlation/request id active when the job was enqueued, so logs from the resulting
    // worker job tie back to the originating HTTP request. NULL ⇒ enqueued outside a request scope.
    correlationId: text('correlation_id'),
    sentAt: timestamp('sent_at', { withTimezone: true }), // NULL ⇒ pending
    ...timestamps,
  },
  (t) => [
    // Partial index: the relay only ever scans the (small) unsent backlog.
    index('outbox_pending_idx').on(t.createdAt).where(sql`${t.sentAt} IS NULL`),
  ],
);

// ─── Dead-letter jobs (queue reliability, 9.6) ────────────────────────────────
// When a durable money/delivery job (issue-tickets, send-confirmation, refunds, …) exhausts its
// pg-boss retries, the payload is captured HERE — durable, queryable, and replayable — instead of
// vanishing into pg-boss internals. The worker's dead-letter handler writes these and alerts
// Sentry; ops can inspect `data` and re-enqueue. `resolvedAt` marks a job that's been replayed/handled.
export const deadLetterJobs = pgTable('dead_letter_jobs', {
  id: uuid('id').primaryKey().defaultRandom(),
  queue: text('queue').notNull(), // the ORIGINAL job/queue name (e.g. 'issue-tickets')
  jobId: text('job_id'), // pg-boss job id (the dead-letter copy), for correlation
  data: jsonb('data').notNull(), // the original payload — enough to replay the job
  resolvedAt: timestamp('resolved_at', { withTimezone: true }), // NULL ⇒ still needs attention
  ...timestamps,
});
