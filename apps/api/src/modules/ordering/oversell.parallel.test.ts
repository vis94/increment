import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import * as schema from '../../db/schema';
import { organizations } from '../../db/schema/identity';
import { events, ticketTypes } from '../../db/schema/catalog';
import { ticketInventory } from '../../db/schema/ordering';
import { createHoldGroup, InsufficientInventoryError } from './inventory';

// True-parallel concurrency proof for INV-1 (no oversell). MUST run against a real Postgres
// SERVER — PGlite is single-connection and cannot exercise genuine concurrent transactions,
// so this is the one inventory test that lives in CI (against a postgres service container),
// not the default PGlite suite. Set PARALLEL_PG_URL to run; otherwise it skips.
const PG = process.env.PARALLEL_PG_URL;
const skip = PG ? false : 'set PARALLEL_PG_URL (a real Postgres) to run — PGlite is single-connection';

test('concurrent holds on the contended row never oversell (INV-1)', { skip }, async () => {
  const TOTAL = 30; // capacity
  const ATTEMPTS = 120; // simultaneous buyers, each trying to hold 1
  const CONCURRENCY = 20; // real connections contending at once

  // PARALLEL_PG_SSL=1 for a managed DB that requires TLS (e.g. Render); CI's local service needs none.
  const ssl = process.env.PARALLEL_PG_SSL ? { rejectUnauthorized: false } : undefined;
  const pool = new Pool({ connectionString: PG, max: CONCURRENCY, ssl });
  const db = drizzle(pool, { schema });
  await migrate(db, { migrationsFolder: join(__dirname, '../../db/migrations') });

  // Fresh, collision-free fixture (unique slug so the test is rerunnable on a persistent DB).
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const [org] = await db
    .insert(organizations)
    .values({ name: 'Load Org', slug: `load-${suffix}` })
    .returning({ id: organizations.id });
  const [event] = await db
    .insert(events)
    .values({ organizationId: org.id, title: 'Onsale', slug: `onsale-${suffix}`, currency: 'USD', status: 'PUBLISHED' })
    .returning({ id: events.id });
  const [tt] = await db
    .insert(ticketTypes)
    .values({ eventId: event.id, organizationId: org.id, name: 'GA', priceCents: 5000, currency: 'USD', quantityTotal: TOTAL })
    .returning({ id: ticketTypes.id });
  await db.insert(ticketInventory).values({ ticketTypeId: tt.id, total: TOTAL, sold: 0, held: 0 });

  // Fire all holds at once and let them genuinely race on the one inventory row.
  const results = await Promise.allSettled(
    Array.from({ length: ATTEMPTS }, () =>
      createHoldGroup(db, { eventId: event.id, lines: [{ ticketTypeId: tt.id, qty: 1 }] }),
    ),
  );

  const succeeded = results.filter((r) => r.status === 'fulfilled').length;
  const rejected = results.filter((r) => r.status === 'rejected');
  const wrongError = rejected.filter((r) => !(r.reason instanceof InsufficientInventoryError));

  const [inv] = await db.select().from(ticketInventory).where(eq(ticketInventory.ticketTypeId, tt.id));
  await pool.end();

  // Exactly the capacity is held; the rest are cleanly rejected as insufficient — never oversold.
  assert.equal(succeeded, TOTAL, `exactly ${TOTAL} holds should succeed, got ${succeeded}`);
  assert.equal(rejected.length, ATTEMPTS - TOTAL, 'the remainder are rejected');
  assert.equal(wrongError.length, 0, 'all rejections are InsufficientInventoryError (no unexpected failures)');
  assert.equal(inv.held, TOTAL, 'held equals capacity');
  assert.equal(inv.total - inv.sold - inv.held, 0, 'available is 0 — no oversell, no undersell');
});
