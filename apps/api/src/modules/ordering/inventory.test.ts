import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../../db/test-db';
import { organizations, users } from '../../db/schema/identity';
import { events, ticketTypes } from '../../db/schema/catalog';
import { ticketInventory, orders, holds } from '../../db/schema/ordering';
import {
  createHoldGroup,
  createOrderForHoldGroup,
  markOrderPaid,
  releaseExpiredHolds,
  releaseAbandonedReservations,
  InsufficientInventoryError,
  InventoryUnavailableError,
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
    .values({ eventId: event.id, organizationId: org.id, name: 'GA', priceCents: PRICE, currency: 'USD', quantityTotal: total })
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

// Helper: hold `qty` then create the order for it (HELD → RESERVED). Returns the order + hold group.
async function holdAndOrder(
  db: Awaited<ReturnType<typeof createTestDb>>['db'],
  ids: { eventId: string; ttId: string; userId: string; orgId: string },
  qty: number,
  opts: { ttlMs?: number; idempotencyKey?: string } = {},
) {
  const { holdGroupId } = await createHoldGroup(db, {
    eventId: ids.eventId,
    lines: [{ ticketTypeId: ids.ttId, qty }],
    ttlMs: opts.ttlMs,
  });
  const order = await createOrderForHoldGroup(db, {
    holdGroupId,
    buyerId: ids.userId,
    organizationId: ids.orgId,
    eventId: ids.eventId,
    currency: 'USD',
    idempotencyKey: opts.idempotencyKey ?? 'idem-resv',
    feeCents: 400,
    lines: [{ ticketTypeId: ids.ttId, qty, unitPriceCents: PRICE }],
  });
  return { holdGroupId, order };
}

// Regression (§6 RESERVED, F2/F5): the reported money-safety gap. A hold backing an in-flight
// payment must NOT be swept; if it is, markOrderPaid's `held -= qty` violates the no-oversell
// CHECK and the webhook tx fails forever (buyer charged, order never finalizes).
test('order creation reserves the hold so the sweeper cannot release an in-flight payment (§6, F2/F5)', async () => {
  const { db } = await createTestDb();
  const ids = await seed(db, 5);

  // SHORT hold timer — under the old behavior it would lapse during card entry.
  const { holdGroupId, order } = await holdAndOrder(db, ids, 3, { ttlMs: 60_000 });

  // The hold is now RESERVED (payment in flight), not ACTIVE.
  const [h] = await db.select().from(holds).where(eq(holds.holdGroupId, holdGroupId));
  assert.equal(h.status, 'RESERVED');

  // Sweep at a time PAST the original hold timer. The regular sweeper only releases ACTIVE
  // holds, so a reserved (in-flight) payment is protected — inventory stays held.
  const pastHoldTimer = new Date(Date.now() + 15 * 60 * 1000);
  assert.equal(
    (await releaseExpiredHolds(db, pastHoldTimer)).released,
    0,
    'reserved hold is NOT released by the sweeper',
  );
  assert.equal((await inv(db, ids.ttId)).held, 3, 'inventory still held for the in-flight payment');

  // The webhook now finalizes cleanly instead of violating the no-oversell CHECK.
  const finalized = await markOrderPaid(db, {
    orderId: order.id,
    payment: { paymentIntentId: 'pi_resv', amountCents: order.amountCents },
  });
  assert.equal(finalized.alreadyFinalized, false);
  const row = await inv(db, ids.ttId);
  assert.equal(row.sold, 3, 'held → sold');
  assert.equal(row.held, 0);
});

test('abandoned reservations are reclaimed once the payment window lapses (§6, F2/F8)', async () => {
  const { db } = await createTestDb();
  const ids = await seed(db, 5);
  const { holdGroupId, order } = await holdAndOrder(db, ids, 3);

  // Within the payment window: nothing is reclaimed.
  assert.equal((await releaseAbandonedReservations(db)).released, 0);
  assert.equal((await inv(db, ids.ttId)).held, 3);

  // Past the payment window with the order still PENDING_PAYMENT (buyer abandoned card entry).
  const pastPaymentWindow = new Date(Date.now() + 25 * 60 * 1000);
  assert.equal((await releaseAbandonedReservations(db, pastPaymentWindow)).released, 1);
  assert.equal((await inv(db, ids.ttId)).held, 0, 'inventory returned to available');

  const [h] = await db.select().from(holds).where(eq(holds.holdGroupId, holdGroupId));
  assert.equal(h.status, 'EXPIRED');
  const [o] = await db.select().from(orders).where(eq(orders.id, order.id));
  assert.equal(o.status, 'PENDING_PAYMENT', 'reclaim does not touch the order');

  // Idempotent: a second pass reclaims nothing (the hold is no longer RESERVED).
  assert.equal((await releaseAbandonedReservations(db, pastPaymentWindow)).released, 0);
});

test('reclaim never releases a hold whose order is already PAID (§6 race-safety)', async () => {
  const { db } = await createTestDb();
  const ids = await seed(db, 5);
  const { order } = await holdAndOrder(db, ids, 3);

  await markOrderPaid(db, { orderId: order.id, payment: { paymentIntentId: 'pi_paid', amountCents: order.amountCents } });

  // Even well past the window, a PAID order's (now CONVERTED) hold is untouched — sold stands.
  const pastPaymentWindow = new Date(Date.now() + 25 * 60 * 1000);
  assert.equal((await releaseAbandonedReservations(db, pastPaymentWindow)).released, 0);
  const row = await inv(db, ids.ttId);
  assert.equal(row.sold, 3);
  assert.equal(row.held, 0);
});

// Backstop (F5): if a webhook arrives AFTER the reclaim released the reservation, markOrderPaid
// re-acquires from current availability rather than driving held negative.
test('a late payment success after reclaim re-acquires available inventory (F5 backstop)', async () => {
  const { db } = await createTestDb();
  const ids = await seed(db, 5);
  const { order } = await holdAndOrder(db, ids, 3);

  // Reclaim runs first (webhook was delayed): inventory returns to available.
  const pastPaymentWindow = new Date(Date.now() + 25 * 60 * 1000);
  assert.equal((await releaseAbandonedReservations(db, pastPaymentWindow)).released, 1);
  assert.equal((await inv(db, ids.ttId)).held, 0);

  // The delayed success still finalizes — re-acquired from availability, never oversold.
  const res = await markOrderPaid(db, {
    orderId: order.id,
    payment: { paymentIntentId: 'pi_late', amountCents: order.amountCents },
  });
  assert.equal(res.alreadyFinalized, false);
  const row = await inv(db, ids.ttId);
  assert.equal(row.sold, 3, 're-acquired into sold');
  assert.equal(row.held, 0);
});

test('a late payment success that can no longer be fulfilled is rejected, not oversold (F5)', async () => {
  const { db } = await createTestDb();
  const ids = await seed(db, 3); // only 3 seats total
  const { order } = await holdAndOrder(db, ids, 3);

  // Reclaim releases the reservation, then someone else grabs all the inventory.
  const pastPaymentWindow = new Date(Date.now() + 25 * 60 * 1000);
  await releaseAbandonedReservations(db, pastPaymentWindow);
  await createHoldGroup(db, { eventId: ids.eventId, lines: [{ ticketTypeId: ids.ttId, qty: 3 }] });
  assert.equal((await inv(db, ids.ttId)).held, 3, 'sold out by another buyer');

  // The late success cannot be honored. markOrderPaid rolls back (Stripe re-delivers → F5
  // reconciliation/refund) rather than overselling — the order stays PENDING_PAYMENT.
  await assert.rejects(
    () => markOrderPaid(db, { orderId: order.id, payment: { paymentIntentId: 'pi_oversell', amountCents: order.amountCents } }),
    InventoryUnavailableError,
  );
  const row = await inv(db, ids.ttId);
  assert.equal(row.sold, 0, 'never oversold');
  assert.equal(row.held, 3);
  const [o] = await db.select().from(orders).where(eq(orders.id, order.id));
  assert.equal(o.status, 'PENDING_PAYMENT', 'order not marked PAID when it cannot be fulfilled');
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
