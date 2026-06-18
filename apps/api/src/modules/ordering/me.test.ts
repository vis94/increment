import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from '../../db/test-db';
import { organizations, users } from '../../db/schema/identity';
import { events, ticketTypes } from '../../db/schema/catalog';
import { ticketInventory } from '../../db/schema/ordering';
import { MeService } from './me.service';
import { OrderingService } from './ordering.service';
import { OrderRefundService } from './refund.service';
import { CatalogService } from '../catalog/catalog.service';
import { MarketingService } from '../marketing/marketing.service';
import { RefundService as SettlementRefundService } from '../settlement/refund.service';
import { FakeSettlementProvider } from '../settlement/fake-settlement.provider';

type Db = Awaited<ReturnType<typeof createTestDb>>['db'];
const PRICE = 5000;

async function seed(db: Db) {
  const [org] = await db.insert(organizations).values({ name: 'Acme', slug: 'acme' }).returning({ id: organizations.id });
  const [buyer] = await db.insert(users).values({ email: 'buyer@example.com', status: 'REGISTERED' }).returning({ id: users.id });
  const [event] = await db
    .insert(events)
    .values({ organizationId: org.id, title: 'Night Show', slug: 'night', currency: 'USD', status: 'PUBLISHED', startsAt: new Date('2030-02-01T20:00:00Z') })
    .returning({ id: events.id });
  const [tt] = await db
    .insert(ticketTypes)
    .values({ eventId: event.id, organizationId: org.id, name: 'GA', priceCents: PRICE, currency: 'USD', quantityTotal: 100 })
    .returning({ id: ticketTypes.id });
  await db.insert(ticketInventory).values({ ticketTypeId: tt.id, total: 100, sold: 0, held: 0 });
  return { orgId: org.id, buyerId: buyer.id, eventId: event.id, ttId: tt.id };
}

const ordering = (db: Db) => {
  const catalog = new CatalogService(db);
  return new OrderingService(db, new FakeSettlementProvider(), catalog, new MarketingService(db, catalog));
};
const meSvc = (db: Db) => new MeService(db, new CatalogService(db), new SettlementRefundService(db, new FakeSettlementProvider()));
const refundSvc = (db: Db) => new OrderRefundService(db, new SettlementRefundService(db, new FakeSettlementProvider()));

async function paidOrder(db: Db, ctx: { eventId: string; ttId: string; buyerId: string }, qty: number, key: string) {
  const s = ordering(db);
  const hold = await s.createHold({ eventId: ctx.eventId, lines: [{ ticketTypeId: ctx.ttId, qty }] });
  const order = await s.createOrder({ holdGroupId: hold.holdGroupId, buyerId: ctx.buyerId, idempotencyKey: key });
  await s.handleSettlementEvent({
    id: `evt_ok_${order.orderId}`,
    type: 'payment_succeeded',
    rawType: 'payment_intent.succeeded',
    paymentIntentId: `pi_fake_${order.orderId}`,
    amountCents: order.amountCents,
  });
  return order;
}

test('my-orders shows the buyer’s purchases with event title/date and refunded total', async () => {
  const { db } = await createTestDb();
  const ctx = await seed(db);
  const a = await paidOrder(db, ctx, 2, 'a');
  await refundSvc(db).refundOrder({ orgId: ctx.orgId, orderId: a.orderId, amountCents: 1000, actorUserId: ctx.buyerId });

  const list = await meSvc(db).orders(ctx.buyerId);
  assert.equal(list.length, 1);
  const o = list[0];
  assert.equal(o.id, a.orderId);
  assert.equal(o.eventTitle, 'Night Show');
  assert.equal(o.eventStartsAt, '2030-02-01T20:00:00.000Z');
  assert.equal(o.status, 'PARTIALLY_REFUNDED');
  assert.equal(o.amountCents, a.amountCents);
  assert.equal(o.refundedCents, 1000);
});

test('my-orders is scoped to the authenticated buyer only (INV-3/§4.2)', async () => {
  const { db } = await createTestDb();
  const ctx = await seed(db);
  await paidOrder(db, ctx, 1, 'a');
  const [other] = await db.insert(users).values({ email: 'other@example.com', status: 'REGISTERED' }).returning({ id: users.id });

  assert.equal((await meSvc(db).orders(ctx.buyerId)).length, 1);
  assert.equal((await meSvc(db).orders(other.id)).length, 0, 'another user sees none of my orders');
});

test('my-orders hides abandoned/never-paid carts (only real purchases)', async () => {
  const { db } = await createTestDb();
  const ctx = await seed(db);
  // A hold + order that never gets a payment_succeeded stays PENDING and must not appear.
  const s = ordering(db);
  const hold = await s.createHold({ eventId: ctx.eventId, lines: [{ ticketTypeId: ctx.ttId, qty: 1 }] });
  await s.createOrder({ holdGroupId: hold.holdGroupId, buyerId: ctx.buyerId, idempotencyKey: 'pending' });

  assert.equal((await meSvc(db).orders(ctx.buyerId)).length, 0);
});
