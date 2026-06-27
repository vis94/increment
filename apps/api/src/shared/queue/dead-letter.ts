import * as Sentry from '@sentry/node';
import { Logger } from '@nestjs/common';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { deadLetterJobs } from '../../db/schema/outbox';
import { stripCorrelation } from './job-context';

type AnyDb = PgDatabase<any, any, any>;

const log = new Logger('DeadLetter');

// Persist a job that exhausted its pg-boss retries (9.6). The payload is recorded durably so a
// money/delivery job (issue-tickets, send-confirmation, refunds, …) is never silently lost — ops
// can inspect `data` and re-enqueue it. Also pages via Sentry. The dead-letter handler is the
// terminal sink, so this never throws back into the queue; a recording failure is logged + sent
// to Sentry instead.
export async function recordDeadLetter(
  db: AnyDb,
  entry: { queue: string; jobId?: string | null; data: unknown },
): Promise<void> {
  try {
    await db.insert(deadLetterJobs).values({
      queue: entry.queue,
      jobId: entry.jobId ?? null,
      // Strip the infra-only correlation key (9.1) the relay merged into the wire payload, so the
      // persisted (ops-/replay-visible) data is the clean original business payload.
      data: stripCorrelation(entry.data) ?? {},
    });
    log.error(`Dead-lettered job from "${entry.queue}" (id=${entry.jobId ?? 'n/a'}) — exhausted retries`);
    Sentry.captureMessage(
      `Dead-lettered job from "${entry.queue}" — exhausted retries; payload persisted for replay`,
      'error',
    );
  } catch (err) {
    // Never let the sink itself fail the queue — just make very loud noise.
    log.error(`Failed to persist dead-letter for "${entry.queue}"`, err as Error);
    Sentry.captureException(err);
  }
}
