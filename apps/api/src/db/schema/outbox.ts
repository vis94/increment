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
    sentAt: timestamp('sent_at', { withTimezone: true }), // NULL ⇒ pending
    ...timestamps,
  },
  (t) => [
    // Partial index: the relay only ever scans the (small) unsent backlog.
    index('outbox_pending_idx').on(t.createdAt).where(sql`${t.sentAt} IS NULL`),
  ],
);
