import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../../db/test-db';
import { organizations, users } from '../../db/schema/identity';
import { events, ticketTypes } from '../../db/schema/catalog';
import { ticketInventory, orders, orderEvents } from '../../db/schema/ordering';
import { payments, processedWebhookEvents } from '../../db/schema/settlement';
import { outbox } from '../../db/schema/outbox';
import { OrderingService } from './ordering.service';
import { CatalogService } from '../catalog/catalog.service';
import { MarketingService } from '../marketing/marketing.service';
import { FakeSettlementProvider } from '../settlement/fake-settlement.provider';
import type { SettlementEvent } from '../settlement/settlement-provider';
import { computeFeeCents, resolveFeePolicy, PLATFORM_DEFAULT_FEE } from './fees';

const PRICE = 5000; // $50.00

type Db = Awaited<ReturnType<typeof createTestDb>>['db'];

// Seed an org / guest / published event / GA type with `total` capacity. Optional fee overrides.
async function seed(
  db: Db,
  total: number,
  opts: { orgFeeBps?: number | null; eventFeeBps?: number | null } = {},
) {
  const [org] = await db
    .insert(organizations)
    .values({ name: 'Acme', slug: 'acme', feeBps: opts.orgFeeBps ?? null })
    .returning({ id: organizations.id });
  const [user] = await db
    .insert(users)
    .values({ email: 'buyer@example.com', status: 'GUEST' })
    .returning({ id: users.id });
  const [event] = await db
    .insert(events)
    .values({
      organizationId: org.id,
      title: 'Show',
      slug: 'show',
      currency: 'USD',
      status: 'PUBLISHED',
      feeBps: opts.eventFeeBps ?? null,
    })
    .returning({ id: events.id });
  const [tt] = await db
    .insert(ticketTypes)
    .values({ eventId: event.id, organizationId: org.id, name: 'GA', priceCents: PRICE, currency: 'USD', quantityTotal: total })
    .returning({ id: ticketTypes.id });
  await db.insert(ticketInventory).values({ ticketTypeId: tt.id, total, sold: 0, held: 0 });
  return { orgId: org.id, userId: user.id, eventId: event.id, ttId: tt.id };
}

const svc = (db: Db) => {
  const catalog = new CatalogService(db);
  return new OrderingService(db, new FakeSettlementProvider(), catalog, new MarketingService(db, catalog));
};

function succeeded(orderId: string, amountCents: number, id = 'evt_ok'): SettlementEvent {
  return {
    id,
    type: 'payment_succeeded',
    rawType: 'payment_intent.succeeded',
    paymentIntentId: `pi_fake_${orderId}`,
    amountCents,
  };
}

async function inv(db: Db, ttId: string) {
  const [row] = await db.select().from(ticketInventory).where(eq(ticketInventory.ticketTypeId, ttId));
  return row as { total: number; sold: number; held: number };
}

test('end-to-end: hold → order → webhook succeeded finalizes & enqueues fulfillment (HR-5/HR-6)', async () => {
  const { db } = await createTestDb();
  const { eventId, ttId, userId } = await seed(db, 5);
  const s = svc(db);

  const hold = await s.createHold({ eventId, lines: [{ ticketTypeId: ttId, qty: 2 }] });
  const order = await s.createOrder({ holdGroupId: hold.holdGroupId, buyerId: userId, idempotencyKey: 'k1' });

  // PaymentIntent id was persisted on the order (so the webhook can find it).
  const [pendingOrder] = await db.select().from(orders).where(eq(orders.id, order.orderId));
  assert.equal(pendingOrder.status, 'PENDING_PAYMENT');
  assert.equal(pendingOrder.paymentIntentId, `pi_fake_${order.orderId}`);

  const res = await s.handleSettlementEvent(succeeded(order.orderId, order.amountCents));
  assert.equal(res.status, 'finalized');

  const row = await inv(db, ttId);
  assert.equal(row.sold, 2, 'held → sold');
  assert.equal(row.held, 0);

  const [paid] = await db.select().from(orders).where(eq(orders.id, order.orderId));
  assert.equal(paid.status, 'PAID');

  const [pay] = await db.select().from(payments).where(eq(payments.orderId, order.orderId));
  assert.equal(pay.status, 'SUCCEEDED');
  assert.equal(pay.amountCents, order.amountCents);

  // HR-6 — issue-tickets is enqueued in the same tx as PAID. send-confirmation is NOT enqueued
  // here; the issue-tickets worker chains it once the tickets exist (so the email contains them).
  const jobs = await db.select().from(outbox).where(eq(outbox.job, 'issue-tickets'));
  assert.equal(jobs.length, 1);
  const confirms = await db.select().from(outbox).where(eq(outbox.job, 'send-confirmation'));
  assert.equal(confirms.length, 0, 'send-confirmation is chained by issue-tickets, not by markOrderPaid');
});

test('duplicate webhook is exactly-once (F6) — no double finalize, no duplicate jobs', async () => {
  const { db } = await createTestDb();
  const { eventId, ttId, userId } = await seed(db, 5);
  const s = svc(db);

  const hold = await s.createHold({ eventId, lines: [{ ticketTypeId: ttId, qty: 2 }] });
  const order = await s.createOrder({ holdGroupId: hold.holdGroupId, buyerId: userId, idempotencyKey: 'k1' });

  const evt = succeeded(order.orderId, order.amountCents, 'evt_dup');
  assert.equal((await s.handleSettlementEvent(evt)).status, 'finalized');
  assert.equal((await s.handleSettlementEvent(evt)).status, 'duplicate'); // same event id

  assert.equal((await inv(db, ttId)).sold, 2, 'sold not double-counted');
  const jobs = await db.select().from(outbox).where(eq(outbox.job, 'issue-tickets'));
  assert.equal(jobs.length, 1, 'fulfillment enqueued exactly once');
  const dedup = await db.select().from(processedWebhookEvents);
  assert.equal(dedup.length, 1);
});

test('card declined → PAYMENT_FAILED and the hold is KEPT for retry (F4)', async () => {
  const { db } = await createTestDb();
  const { eventId, ttId, userId } = await seed(db, 5);
  const s = svc(db);

  const hold = await s.createHold({ eventId, lines: [{ ticketTypeId: ttId, qty: 2 }] });
  const order = await s.createOrder({ holdGroupId: hold.holdGroupId, buyerId: userId, idempotencyKey: 'k1' });

  const failed: SettlementEvent = {
    id: 'evt_fail',
    type: 'payment_failed',
    rawType: 'payment_intent.payment_failed',
    paymentIntentId: `pi_fake_${order.orderId}`,
    amountCents: order.amountCents,
  };
  assert.equal((await s.handleSettlementEvent(failed)).status, 'payment_failed');

  const [o] = await db.select().from(orders).where(eq(orders.id, order.orderId));
  assert.equal(o.status, 'PAYMENT_FAILED');
  assert.equal((await inv(db, ttId)).held, 2, 'hold retained so the buyer can retry another card');
  const jobs = await db.select().from(outbox);
  assert.equal(jobs.length, 0, 'no fulfillment on a failed payment');
});

test('webhook for an unknown payment intent throws so Stripe retries (F5)', async () => {
  const { db } = await createTestDb();
  const s = svc(db);
  await assert.rejects(
    () => s.handleSettlementEvent(succeeded('00000000-0000-0000-0000-000000000000', 5000)),
    /no order for payment intent/i,
  );
});

test('unhandled event types are recorded and ignored', async () => {
  const { db } = await createTestDb();
  const s = svc(db);
  const res = await s.handleSettlementEvent({
    id: 'evt_other',
    type: 'unhandled',
    rawType: 'charge.updated',
  });
  assert.equal(res.status, 'ignored');
  const dedup = await db.select().from(processedWebhookEvents);
  assert.equal(dedup.length, 1);
});

test('fee resolves event → org → platform default, and computes server-side', async () => {
  // default
  assert.deepEqual(resolveFeePolicy({}), PLATFORM_DEFAULT_FEE);
  // org overrides default
  assert.equal(resolveFeePolicy({ org: { feeBps: 800, feeFlatCents: null } }).bps, 800);
  // event overrides org
  assert.equal(
    resolveFeePolicy({ event: { feeBps: 300, feeFlatCents: null }, org: { feeBps: 800, feeFlatCents: null } }).bps,
    300,
  );
  // computation: 5% of $100 + $1 flat × 2 tickets = 500 + 200 = 700
  assert.equal(computeFeeCents(10000, 2, { bps: 500, flatCents: 100 }), 700);
});

test('order stores the full money breakdown and it reconciles to the total (CHECK)', async () => {
  const { db } = await createTestDb();
  const { eventId, ttId, userId } = await seed(db, 5);
  const s = svc(db);

  const hold = await s.createHold({ eventId, lines: [{ ticketTypeId: ttId, qty: 2 }] });
  const order = await s.createOrder({ holdGroupId: hold.holdGroupId, buyerId: userId, idempotencyKey: 'k1' });

  const [o] = await db.select().from(orders).where(eq(orders.id, order.orderId));
  // face = 2 × $50 = $100.00; default fee 7% = $7.00; no discount/tax yet.
  assert.equal(o.subtotalCents, 2 * PRICE, 'subtotal = face value');
  assert.equal(o.discountCents, 0);
  assert.equal(o.taxCents, 0);
  // The DB orders_amount_breakdown CHECK guarantees this identity held on write.
  assert.equal(o.amountCents, o.subtotalCents - o.discountCents + o.taxCents + o.feeCents);
});

test('order_events records the lifecycle trail created → paid (support/debugging)', async () => {
  const { db } = await createTestDb();
  const { eventId, ttId, userId } = await seed(db, 5);
  const s = svc(db);

  const hold = await s.createHold({ eventId, lines: [{ ticketTypeId: ttId, qty: 1 }] });
  const order = await s.createOrder({ holdGroupId: hold.holdGroupId, buyerId: userId, idempotencyKey: 'k1' });

  let trail = await db.select().from(orderEvents).where(eq(orderEvents.orderId, order.orderId));
  assert.deepEqual(
    trail.map((e) => e.type),
    ['created'],
    'order creation logged',
  );

  await s.handleSettlementEvent(succeeded(order.orderId, order.amountCents));
  trail = await db.select().from(orderEvents).where(eq(orderEvents.orderId, order.orderId));
  assert.deepEqual(
    trail.map((e) => e.type),
    ['created', 'paid'],
    'finalize appended a paid event',
  );
  const paid = trail.find((e) => e.type === 'paid')!;
  assert.equal(paid.fromStatus, 'PENDING_PAYMENT');
  assert.equal(paid.toStatus, 'PAID');
});

test('order amount reflects the resolved (overridden) fee', async () => {
  const { db } = await createTestDb();
  // event fee 10% overrides org fee 5%
  const { eventId, ttId, userId } = await seed(db, 5, { orgFeeBps: 500, eventFeeBps: 1000 });
  const s = svc(db);
  const hold = await s.createHold({ eventId, lines: [{ ticketTypeId: ttId, qty: 2 }] });
  const order = await s.createOrder({ holdGroupId: hold.holdGroupId, buyerId: userId, idempotencyKey: 'k1' });
  // face = 2 × $50 = $100.00; fee = 10% = $10.00 ⇒ amount = $110.00
  assert.equal(order.amountCents, 2 * PRICE + 1000);
});
