import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DB } from '../../db/db.module';
import type { Db } from '../../db/client';

@Controller()
export class HealthController {
  constructor(@Inject(DB) private readonly db: Db) {}

  // Liveness — process is up and serving HTTP. No external dependencies.
  @Get('healthz')
  liveness() {
    return { status: 'ok' };
  }

  // Readiness — safe to receive traffic, i.e. the primary DB is reachable.
  @Get('readyz')
  async readiness() {
    try {
      await this.db.execute(sql`select 1`);
      return { status: 'ok', db: 'up' };
    } catch {
      throw new ServiceUnavailableException({ status: 'degraded', db: 'down' });
    }
  }
}
