import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../../db/test-db';
import { organizations, users } from '../../db/schema/identity';
import { events, ticketTypes } from '../../db/schema/catalog';
import { ticketInventory, orders } from '../../db/schema/ordering';
import {
  createHoldGroup,
  createOrderForHoldGroup,
  markOrderPaid,
  releaseExpiredHolds,
  InsufficientInventoryError,
} from './inventory';

const PRICE = 5000; // $50.00 (INV-5, minor units)

// Seed one org / user / event / ticket type with `total` capacity.
async function seed(db: Awaited<ReturnType<typeof createTestDb>>['db'], total: number) {
  const [org] = await db
    .insert(organizations)
    .values({ name: 'Acme Events', slug: 'acme' })
    .returning({ id: organizations.id });
  const [user] = await db
    .insert(users)
    .values({ email: 'buyer@example.com', status: 'GUEST' })
    .returning({ id: users.id });
  const [event] = await db
    .insert(events)
    .values({ organizationId: org.id, title: 'Show', slug: 'show', currency: 'USD', status: 'PUBLISHED' })
    .returning({ id: events.id });
  const [tt] = await db
    .insert(ticketTypes)
    .values({ eventId: event.id, organizationId: org.id, name: 'GA', priceCents: PRICE, currency: 'USD' })
    .returning({ id: ticketTypes.id });
  await db.insert(ticketInventory).values({ ticketTypeId: tt.id, total, sold: 0, held: 0 });
  return { orgId: org.id, userId: user.id, eventId: event.id, ttId: tt.id };
}

async function inv(db: any, ttId: string) {
  const [row] = await db.select().from(ticketInventory).where(eq(ticketInventory.ticketTypeId, ttId));
  return row as { total: number; sold: number; held: number };
}

test('hold decrements availability (AVAILABLE → HELD)', async () => {
  const { db } = await createTestDb();
  const { eventId, ttId } = await seed(db, 2);

  await createHoldGroup(db, { eventId, lines: [{ ticketTypeId: ttId, qty: 2 }] });

  const row = await inv(db, ttId);
  assert.equal(row.held, 2);
  assert.equal(row.total - row.sold - row.held, 0, 'available should be 0');
});

test('cannot oversell — hold beyond availability is rejected (INV-1)', async () => {
  const { db } = await createTestDb();
  const { eventId, ttId } = await seed(db, 2);

  await createHoldGroup(db, { eventId, lines: [{ ticketTypeId: ttId, qty: 2 }] });

  await assert.rejects(
    () => createHoldGroup(db, { eventId, lines: [{ ticketTypeId: ttId, qty: 1 }] }),
    InsufficientInventoryError,
  );

  const row = await inv(db, ttId);
  assert.equal(row.held, 2, 'held must not exceed total');
});

test('no-oversell holds across many sequential attempts (logic-level)', async () => {
  const { db } = await createTestDb();
  const { eventId, ttId } = await seed(db, 10);

  let ok = 0;
  let rejected = 0;
  for (let i = 0; i < 15; i++) {
    try {
      await createHoldGroup(db, { eventId, lines: [{ ticketTypeId: ttId, qty: 1 }] });
      ok++;
    } catch (e) {
      if (e instanceof InsufficientInventoryError) rejected++;
      else throw e;
    }
  }

  assert.equal(ok, 10, 'exactly capacity many holds succeed');
  assert.equal(rejected, 5, 'the rest are rejected');
  assert.equal((await inv(db, ttId)).held, 10);
});

test('finalize moves held → sold and is idempotent (RESERVED → SOLD, F6)', async () => {
  const { db } = await createTestDb();
  const { eventId, ttId, userId, orgId } = await seed(db, 5);

  const { holdGroupId } = await createHoldGroup(db, { eventId, lines: [{ ticketTypeId: ttId, qty: 3 }] });
  const order = await createOrderForHoldGroup(db, {
    holdGroupId,
    buyerId: userId,
    organizationId: orgId,
    eventId,
    currency: 'USD',
    idempotencyKey: 'idem-1',
    feeCents: 400,
    lines: [{ ticketTypeId: ttId, qty: 3, unitPriceCents: PRICE }],
  });

  assert.equal(order.amountCents, 3 * PRICE + 400, 'buyer pays face + fee');

  const payment = { paymentIntentId: 'pi_test_1', amountCents: order.amountCents };
  const first = await markOrderPaid(db, { orderId: order.id, payment });
  assert.equal(first.alreadyFinalized, false);

  let row = await inv(db, ttId);
  assert.equal(row.sold, 3);
  assert.equal(row.held, 0, 'held released into sold');

  // Duplicate webhook — must be a no-op, no double decrement.
  const second = await markOrderPaid(db, { orderId: order.id, payment });
  assert.equal(second.alreadyFinalized, true);
  row = await inv(db, ttId);
  assert.equal(row.sold, 3, 'sold unchanged on replay');

  const [o] = await db.select().from(orders).where(eq(orders.id, order.id));
  assert.equal(o.status, 'PAID');
});

test('sweeper releases expired holds back to AVAILABLE (§7.5)', async () => {
  const { db } = await createTestDb();
  const { eventId, ttId } = await seed(db, 5);

  // ttlMs negative ⇒ already expired at creation.
  await createHoldGroup(db, { eventId, lines: [{ ticketTypeId: ttId, qty: 3 }], ttlMs: -1000 });
  assert.equal((await inv(db, ttId)).held, 3);

  const { released } = await releaseExpiredHolds(db);
  assert.equal(released, 1);
  assert.equal((await inv(db, ttId)).held, 0, 'inventory returned to available');

  // Running again releases nothing (already EXPIRED — released at most once).
  assert.equal((await releaseExpiredHolds(db)).released, 0);
});

test('database CHECK constraint blocks oversell even on a raw write (INV-1 belt-and-suspenders)', async () => {
  const { db } = await createTestDb();
  const { ttId } = await seed(db, 2);

  await assert.rejects(
    () =>
      db
        .update(ticketInventory)
        .set({ held: 3 }) // 3 > total(2) ⇒ violates inv_no_oversell
        .where(eq(ticketInventory.ticketTypeId, ttId)),
    /inv_no_oversell|check constraint/i,
  );
});
