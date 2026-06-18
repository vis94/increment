import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from '../../db/test-db';
import { organizations, users } from '../../db/schema/identity';
import { events, ticketTypes } from '../../db/schema/catalog';
import { ticketInventory } from '../../db/schema/ordering';
import { OrderingService } from './ordering.service';
import { OrderRefundService } from './refund.service';
import { OrderReportingService } from './reporting.service';
import { CatalogService } from '../catalog/catalog.service';
import { MarketingService } from '../marketing/marketing.service';
import { RefundService as SettlementRefundService } from '../settlement/refund.service';
import { FakeSettlementProvider } from '../settlement/fake-settlement.provider';

const PRICE = 5000;
type Db = Awaited<ReturnType<typeof createTestDb>>['db'];

async function seed(db: Db) {
  const [org] = await db.insert(organizations).values({ name: 'Acme', slug: 'acme' }).returning({ id: organizations.id });
  const [user] = await db.insert(users).values({ email: 'buyer@example.com', status: 'GUEST' }).returning({ id: users.id });
  const [event] = await db
    .insert(events)
    .values({ organizationId: org.id, title: 'Show', slug: 'show', currency: 'USD', status: 'PUBLISHED' })
    .returning({ id: events.id });
  const [tt] = await db
    .insert(ticketTypes)
    .values({ eventId: event.id, organizationId: org.id, name: 'GA', priceCents: PRICE, currency: 'USD', quantityTotal: 100 })
    .returning({ id: ticketTypes.id });
  await db.insert(ticketInventory).values({ ticketTypeId: tt.id, total: 100, sold: 0, held: 0 });
  return { orgId: org.id, userId: user.id, eventId: event.id, ttId: tt.id };
}

const orderingSvc = (db: Db) => {
  const catalog = new CatalogService(db);
  return new OrderingService(db, new FakeSettlementProvider(), catalog, new MarketingService(db, catalog));
};
const reportingSvc = (db: Db) => new OrderReportingService(db, new SettlementRefundService(db, new FakeSettlementProvider()));
const refundSvc = (db: Db) => new OrderRefundService(db, new SettlementRefundService(db, new FakeSettlementProvider()));

async function paidOrder(db: Db, ctx: { eventId: string; ttId: string; userId: string }, qty: number, key: string) {
  const s = orderingSvc(db);
  const hold = await s.createHold({ eventId: ctx.eventId, lines: [{ ticketTypeId: ctx.ttId, qty }] });
  const order = await s.createOrder({ holdGroupId: hold.holdGroupId, buyerId: ctx.userId, idempotencyKey: key });
  await s.handleSettlementEvent({
    id: `evt_ok_${order.orderId}`,
    type: 'payment_succeeded',
    rawType: 'payment_intent.succeeded',
    paymentIntentId: `pi_fake_${order.orderId}`,
    amountCents: order.amountCents,
  });
  return order;
}

test('sales report aggregates gross/fees/tax (ADR-011) and nets out refunds', async () => {
  const { db } = await createTestDb();
  const ctx = await seed(db);
  const a = await paidOrder(db, ctx, 1, 'a'); // refunded in full
  const b = await paidOrder(db, ctx, 1, 'b'); // partially refunded
  const c = await paidOrder(db, ctx, 2, 'c'); // untouched
  const rf = refundSvc(db);
  await rf.refundOrder({ orgId: ctx.orgId, orderId: a.orderId, actorUserId: ctx.userId });
  await rf.refundOrder({ orgId: ctx.orgId, orderId: b.orderId, amountCents: 2000, actorUserId: ctx.userId });

  const r = await reportingSvc(db).salesReport(ctx.orgId);
  assert.equal(r.ordersCount, 3);
  assert.equal(r.grossSalesCents, 20000, 'face value Σ subtotal (5000·4 tickets)');
  assert.equal(r.platformFeesCents, 1400, '7% default platform fee on each order’s face');
  assert.equal(r.taxCollectedCents, 0);
  assert.equal(r.totalChargedCents, a.amountCents + b.amountCents + c.amountCents);
  assert.equal(r.refundedCents, a.amountCents + 2000, 'full refund of A + partial of B');
  assert.equal(r.netCollectedCents, r.totalChargedCents - r.refundedCents);
});

test('listOrders shows status, refunded amount, refundable flag, and buyer email', async () => {
  const { db } = await createTestDb();
  const ctx = await seed(db);
  const a = await paidOrder(db, ctx, 1, 'a');
  const c = await paidOrder(db, ctx, 2, 'c');
  await refundSvc(db).refundOrder({ orgId: ctx.orgId, orderId: a.orderId, actorUserId: ctx.userId });

  const rows = await reportingSvc(db).listOrders(ctx.orgId);
  assert.equal(rows.length, 2);
  const byId = new Map(rows.map((o) => [o.id, o]));

  const ra = byId.get(a.orderId)!;
  assert.equal(ra.status, 'REFUNDED');
  assert.equal(ra.refundedCents, a.amountCents);
  assert.equal(ra.refundable, false);
  assert.equal(ra.buyerEmail, 'buyer@example.com');

  const rc = byId.get(c.orderId)!;
  assert.equal(rc.status, 'PAID');
  assert.equal(rc.refundedCents, 0);
  assert.equal(rc.refundable, true);
});

test('reporting is tenant-scoped (INV-3)', async () => {
  const { db } = await createTestDb();
  const ctx = await seed(db);
  await paidOrder(db, ctx, 1, 'a');
  const [other] = await db.insert(organizations).values({ name: 'Other', slug: 'other' }).returning({ id: organizations.id });

  assert.equal((await reportingSvc(db).salesReport(other.id)).ordersCount, 0);
  assert.equal((await reportingSvc(db).listOrders(other.id)).length, 0);
});
