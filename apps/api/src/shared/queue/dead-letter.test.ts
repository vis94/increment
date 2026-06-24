import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../../db/test-db';
import { deadLetterJobs } from '../../db/schema/outbox';
import { recordDeadLetter } from './dead-letter';

test('recordDeadLetter persists the queue + payload for replay', async () => {
  const { db } = await createTestDb();
  await recordDeadLetter(db, { queue: 'issue-tickets', jobId: 'job_123', data: { orderId: 'o1' } });

  const [row] = await db.select().from(deadLetterJobs).where(eq(deadLetterJobs.queue, 'issue-tickets'));
  assert.equal(row.jobId, 'job_123');
  assert.deepEqual(row.data, { orderId: 'o1' });
  assert.equal(row.resolvedAt, null, 'starts unresolved (needs attention)');
});

test('recordDeadLetter never throws back into the queue, even on a bad db', async () => {
  // The dead-letter handler is the terminal sink; a recording failure must be swallowed (logged +
  // Sentry) so it can't trigger another dead-letter loop.
  const brokenDb = { insert: () => ({ values: async () => { throw new Error('db down'); } }) } as never;
  await assert.doesNotReject(() => recordDeadLetter(brokenDb, { queue: 'send-confirmation', data: { orderId: 'o2' } }));
});
