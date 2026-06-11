import 'dotenv/config';
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { createBoss } from './shared/queue/pg-boss.queue';
import { JOB } from './shared/queue/queue';
import { createDb } from './db/client';
import { releaseExpiredHolds } from './modules/ordering/inventory';

// Background worker process (separate from the API). Hosts pg-boss job handlers:
// the hold sweeper (§7.5) now, plus fulfillment + notifications as they land (Phase 4).
async function main() {
  const log = new Logger('Worker');
  const db = createDb();
  const boss = await createBoss();

  boss.on('error', (err) => log.error('pg-boss error', err as Error));
  await boss.start();

  // §7.5 — release expired holds back to AVAILABLE, every minute.
  await boss.work(JOB.SWEEP_HOLDS, async () => {
    const { released } = await releaseExpiredHolds(db);
    if (released > 0) log.log(`Released ${released} expired hold(s)`);
  });
  await boss.schedule(JOB.SWEEP_HOLDS, '* * * * *');

  // Phase 4 stubs — idempotent fulfillment + notifications (F11). Wired in Phase 2/4.
  await boss.work(JOB.ISSUE_TICKETS, async () => {
    log.warn('issue-tickets handler not implemented yet (Phase 4)');
  });
  await boss.work(JOB.SEND_CONFIRMATION, async () => {
    log.warn('send-confirmation handler not implemented yet (Phase 4)');
  });

  log.log('Worker started');

  const shutdown = async () => {
    log.log('Worker shutting down');
    await boss.stop();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

void main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
