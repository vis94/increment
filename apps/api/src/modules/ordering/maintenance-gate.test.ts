import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ServiceUnavailableException } from '@nestjs/common';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { createTestDb } from '../../db/test-db';
import { setMaintenanceMode } from '../../shared/platform-flags';
import { OrderingService } from './ordering.service';

// The kill-switch check is the first line of createHold/createOrder — before any provider dep is
// touched — so stub deps are never reached and this exercises the gate directly.
function svc(db: PgDatabase<any, any, any>): OrderingService {
  return new OrderingService(db, {} as never, {} as never, {} as never);
}

test('maintenance mode blocks createHold with 503 (kill switch, 9.6)', async () => {
  const { db } = await createTestDb();
  await setMaintenanceMode(db, { enabled: true, note: 'halt sales' });
  await assert.rejects(
    () => svc(db).createHold({ eventId: 'evt', lines: [{ ticketTypeId: 'tt', qty: 1 }] }),
    ServiceUnavailableException,
  );
});

test('maintenance mode blocks createOrder with 503 (kill switch, 9.6)', async () => {
  const { db } = await createTestDb();
  await setMaintenanceMode(db, { enabled: true, note: 'halt sales' });
  await assert.rejects(
    () => svc(db).createOrder({ holdGroupId: 'hg', buyerId: 'b', idempotencyKey: 'k' }),
    ServiceUnavailableException,
  );
});

test('with maintenance OFF the gate does not block (falls through to normal validation)', async () => {
  const { db } = await createTestDb();
  // Off by default → passes the kill-switch gate, then fails normal validation — NOT a 503.
  await assert.rejects(
    () => svc(db).createHold({ eventId: '', lines: [] }),
    (e: unknown) => e instanceof Error && !(e instanceof ServiceUnavailableException),
  );
});
