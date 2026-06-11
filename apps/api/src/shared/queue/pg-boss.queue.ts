import PgBoss from 'pg-boss';
import type { JobName, Queue } from './queue';

// pg-boss-backed implementation of the Queue interface (ADR-006). One pg-boss instance
// per process; the API enqueues, the worker process consumes.
export class PgBossQueue implements Queue {
  constructor(private readonly boss: PgBoss) {}

  async send<T extends object>(job: JobName, data: T): Promise<void> {
    await this.boss.send(job, data);
  }
}

export async function createBoss(connectionString = process.env.DATABASE_URL): Promise<PgBoss> {
  return new PgBoss(connectionString ?? '');
}
