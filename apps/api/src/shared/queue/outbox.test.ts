import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from '../../db/test-db';
import { outbox } from '../../db/schema/outbox';
import { drainOutbox, enqueueInTx } from './outbox';
import { CORRELATION_KEY } from './job-context';
import { runWithRequestId } from '../request-context';
import type { JobName, Queue } from './queue';

// A Queue double that records what the relay sends.
class RecordingQueue implements Queue {
  sent: { job: JobName; data: object }[] = [];
  async send<T extends object>(job: JobName, data: T): Promise<void> {
    this.sent.push({ job, data });
  }
}

test('enqueueInTx stamps the active correlation id; null outside a request scope (9.1)', async () => {
  const { db } = await createTestDb();

  await runWithRequestId('req-enqueue', async () => {
    await enqueueInTx(db, 'issue-tickets' as JobName, { orderId: 'o1' });
  });
  await enqueueInTx(db, 'send-confirmation' as JobName, { orderId: 'o2' }); // no scope

  const rows = await db.select().from(outbox);
  const byJob = Object.fromEntries(rows.map((r) => [r.job, r.correlationId]));
  assert.equal(byJob['issue-tickets'], 'req-enqueue');
  assert.equal(byJob['send-confirmation'], null);
});

test('drainOutbox carries the correlation id into the job payload, and omits it when absent', async () => {
  const { db } = await createTestDb();
  await runWithRequestId('req-relay', async () => {
    await enqueueInTx(db, 'issue-tickets' as JobName, { orderId: 'o1' });
  });
  await enqueueInTx(db, 'send-confirmation' as JobName, { orderId: 'o2' });

  const queue = new RecordingQueue();
  const { sent } = await drainOutbox(db, queue);
  assert.equal(sent, 2);

  const issue = queue.sent.find((s) => s.job === 'issue-tickets')!;
  assert.deepEqual(issue.data, { orderId: 'o1', [CORRELATION_KEY]: 'req-relay' });
  const confirm = queue.sent.find((s) => s.job === 'send-confirmation')!;
  assert.deepEqual(confirm.data, { orderId: 'o2' }); // no correlation id → payload untouched

  // Drained rows are marked sent (not re-sent on the next drain).
  const again = await drainOutbox(db, queue);
  assert.equal(again.sent, 0);
});
