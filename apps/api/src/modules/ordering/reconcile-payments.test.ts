import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../../db/test-db';
import { organizations, users } from '../../db/schema/identity';
import { events, ticketTypes } from '../../db/schema/catalog';
import { ticketInventory, orders, holds } from '../../db/schema/ordering';
import { outbox } from '../../db/schema/outbox';
import { createHoldGroup, createOrderForHoldGroup } from './inventory';
import { reconcilePendingPayments } from './reconcile-payments';
import { FakeSettlementProvider } from '../settlement/fake-settlement.provider';

const PRICE = 1000;

// Wide window + a future `now` so the just-created order always qualifies regardless of clock.
const RECON = { minAgeMs: 0, maxAgeMs: 10 * 365 * 24 * 60 * 60 * 1000 } as const;
const future = () => new Date(Date.now() + 60_000);

type Db = Awaited<ReturnType<typeof createTestDb>>['db'];

async function seed(db: Db, total: number) {
  const [org] = await db.insert(organizations).values({ name: 'Acme', slug: 'acme' }).returning({ id: organizations.id });
  const [user] = await db.insert(users).values({ email: 'b@e.com', status: 'GUEST' }).returning({ id: users.id });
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

// A realistic pre-webhook order: HELD → RESERVED, PENDING_PAYMENT, with a payment intent set
// (as the live flow does after createCharge) but no succeeded webhook yet.
async function pendingOrder(db: Db, ids: { orgId: string; userId: string; eventId: string; ttId: string }, qty: number, pi: string) {
  const { holdGroupId } = await createHoldGroup(db, { eventId: ids.eventId, lines: [{ ticketTypeId: ids.ttId, qty }] });
  const order = await createOrderForHoldGroup(db, {
    holdGroupId,
    buyerId: ids.userId,
    organizationId: ids.orgId,
    eventId: ids.eventId,
    currency: 'USD',
    idempotencyKey: `idem-${pi}`,
    feeCents: 100,
    lines: [{ ticketTypeId: ids.ttId, qty, unitPriceCents: PRICE }],
  });
  await db.update(orders).set({ paymentIntentId: pi }).where(eq(orders.id, order.id));
  return { ...order, holdGroupId };
}

async function inv(db: Db, ttId: string) {
  const [row] = await db.select().from(ticketInventory).where(eq(ticketInventory.ticketTypeId, ttId));
  return row as { total: number; sold: number; held: number };
}

test('recovers an order whose succeeded webhook was lost (finalizes + enqueues tickets)', async () => {
  const { db } = await createTestDb();
  const ids = await seed(db, 5);
  const order = await pendingOrder(db, ids, 3, 'pi_lost');

  const settlement = new FakeSettlementProvider();
  settlement.setPaymentIntentState({ paymentIntentId: 'pi_lost', status: 'succeeded', amountCents: order.amountCents });

  const res = await reconcilePendingPayments(db, settlement, RECON, future());
  assert.equal(res.recovered, 1);
  assert.equal(res.diverged, 0);

  const [o] = await db.select().from(orders).where(eq(orders.id, order.id));
  assert.equal(o.status, 'PAID');
  const row = await inv(db, ids.ttId);
  assert.equal(row.sold, 3);
  assert.equal(row.held, 0);

  // Ticket issuance was enqueued transactionally by markOrderPaid (so the buyer gets their ticket).
  const jobs = await db.select().from(outbox).where(eq(outbox.job, 'issue-tickets'));
  assert.equal(jobs.some((j) => (j.data as { orderId?: string }).orderId === order.id), true);
});

test('is idempotent — a second run (or a late real webhook) does not double-finalize', async () => {
  const { db } = await createTestDb();
  const ids = await seed(db, 5);
  const order = await pendingOrder(db, ids, 2, 'pi_idem');
  const settlement = new FakeSettlementProvider();
  settlement.setPaymentIntentState({ paymentIntentId: 'pi_idem', status: 'succeeded', amountCents: order.amountCents });

  const first = await reconcilePendingPayments(db, settlement, RECON, future());
  assert.equal(first.recovered, 1);
  const second = await reconcilePendingPayments(db, settlement, RECON, future());
  assert.equal(second.recovered, 0, 'already finalized — no double recovery');
  assert.equal((await inv(db, ids.ttId)).sold, 2, 'sold unchanged on replay');
});

test('leaves orders whose payment intent has not succeeded', async () => {
  const { db } = await createTestDb();
  const ids = await seed(db, 5);
  const order = await pendingOrder(db, ids, 2, 'pi_proc');
  const settlement = new FakeSettlementProvider();
  settlement.setPaymentIntentState({ paymentIntentId: 'pi_proc', status: 'processing', amountCents: order.amountCents });

  const res = await reconcilePendingPayments(db, settlement, RECON, future());
  assert.equal(res.recovered, 0);
  const [o] = await db.select().from(orders).where(eq(orders.id, order.id));
  assert.equal(o.status, 'PENDING_PAYMENT', 'untouched until the payment actually succeeds');
  assert.equal((await inv(db, ids.ttId)).sold, 0);
});

test('flags an amount mismatch instead of finalizing on a wrong amount (INV-5)', async () => {
  const { db } = await createTestDb();
  const ids = await seed(db, 5);
  const order = await pendingOrder(db, ids, 2, 'pi_mismatch');
  const settlement = new FakeSettlementProvider();
  // Stripe reports a DIFFERENT amount than the order's server-computed total.
  settlement.setPaymentIntentState({ paymentIntentId: 'pi_mismatch', status: 'succeeded', amountCents: order.amountCents + 500 });

  const res = await reconcilePendingPayments(db, settlement, RECON, future());
  assert.equal(res.mismatched, 1);
  assert.equal(res.recovered, 0);
  const [o] = await db.select().from(orders).where(eq(orders.id, order.id));
  assert.equal(o.status, 'PENDING_PAYMENT', 'never finalized on a mismatched amount');
  assert.equal((await inv(db, ids.ttId)).sold, 0);
});

test('flags a paid-but-sold-out order as diverged instead of overselling (F5)', async () => {
  const { db } = await createTestDb();
  const ids = await seed(db, 3);
  const order = await pendingOrder(db, ids, 3, 'pi_div');

  // Simulate: the reservation was swept and the seats were resold elsewhere before the lost
  // webhook is recovered — so finalization must NOT oversell.
  await db.update(holds).set({ status: 'EXPIRED' }).where(eq(holds.holdGroupId, order.holdGroupId));
  await db.update(ticketInventory).set({ held: 0, sold: 3 }).where(eq(ticketInventory.ticketTypeId, ids.ttId));

  const settlement = new FakeSettlementProvider();
  settlement.setPaymentIntentState({ paymentIntentId: 'pi_div', status: 'succeeded', amountCents: order.amountCents });

  const res = await reconcilePendingPayments(db, settlement, RECON, future());
  assert.equal(res.diverged, 1);
  assert.equal(res.recovered, 0);

  const [o] = await db.select().from(orders).where(eq(orders.id, order.id));
  assert.equal(o.status, 'PENDING_PAYMENT', 'not finalized — surfaced for a refund, never oversold');
  assert.equal((await inv(db, ids.ttId)).sold, 3, 'inventory never exceeded total');
});
