import { test } from 'node:test';
import assert from 'node:assert/strict';
import { and, eq } from 'drizzle-orm';
import { createTestDb } from '../../db/test-db';
import { organizations, users } from '../../db/schema/identity';
import { events, ticketTypes } from '../../db/schema/catalog';
import { ticketInventory, orders, orderEvents } from '../../db/schema/ordering';
import { payments, refunds } from '../../db/schema/settlement';
import { auditLog } from '../../db/schema/audit';
import { tickets } from '../../db/schema/fulfillment';
import { outbox } from '../../db/schema/outbox';
import { OrderingService } from './ordering.service';
import { OrderRefundService } from './refund.service';
import { CatalogService } from '../catalog/catalog.service';
import { MarketingService } from '../marketing/marketing.service';
import { RefundService as SettlementRefundService } from '../settlement/refund.service';
import { FakeSettlementProvider } from '../settlement/fake-settlement.provider';
import type { SettlementEvent } from '../settlement/settlement-provider';
import { createTicketSigner } from '../fulfillment/create-ticket-signer';
import { issueTicketsForOrder } from '../fulfillment/issue-tickets';
import { revokeTicketsForOrder } from '../fulfillment/revoke-tickets';
import { refundCancelledEventOrders } from './cancel-event';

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

const refundSvc = (db: Db) => new OrderRefundService(db, new SettlementRefundService(db, new FakeSettlementProvider()));

// Build a PAID order (creates the payments row the refund path needs).
async function paidOrder(db: Db, ctx: { eventId: string; ttId: string; userId: string }, qty = 2, key = 'k') {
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
  return order; // { orderId, amountCents, ... }
}

const orderStatus = async (db: Db, id: string) =>
  (await db.select({ status: orders.status }).from(orders).where(eq(orders.id, id)))[0]?.status;

test('full refund → order REFUNDED, refund row + audit (INV-9) recorded, revoke enqueued (HR-6)', async () => {
  const { db } = await createTestDb();
  const ctx = await seed(db);
  const order = await paidOrder(db, ctx, 2);

  const res = await refundSvc(db).refundOrder({
    orgId: ctx.orgId,
    orderId: order.orderId,
    actorUserId: ctx.userId,
    reason: 'customer request',
  });

  assert.equal(res.orderStatus, 'REFUNDED');
  assert.equal(res.amountCents, order.amountCents, 'full remaining refunded');
  assert.equal(await orderStatus(db, order.orderId), 'REFUNDED');

  const [pay] = await db.select().from(payments).where(eq(payments.orderId, order.orderId));
  const refundRows = await db.select().from(refunds).where(eq(refunds.paymentId, pay.id));
  assert.equal(refundRows.length, 1);
  assert.equal(refundRows[0].status, 'SUCCEEDED');
  assert.equal(refundRows[0].initiatedByUserId, ctx.userId);

  const audits = await db.select().from(auditLog).where(eq(auditLog.targetId, order.orderId));
  assert.equal(audits.length, 1, 'one audit row (INV-9)');
  assert.equal(audits[0].action, 'refund.issue');
  assert.equal(audits[0].actorUserId, ctx.userId);
  assert.equal(audits[0].organizationId, ctx.orgId);

  const jobs = await db.select().from(outbox).where(eq(outbox.job, 'revoke-tickets'));
  assert.equal(jobs.length, 1, 'revoke-tickets enqueued');
  assert.equal((jobs[0].data as { orderId: string }).orderId, order.orderId);

  const ev = await db.select().from(orderEvents).where(and(eq(orderEvents.orderId, order.orderId), eq(orderEvents.type, 'refunded')));
  assert.equal(ev.length, 1);
});

test('revoke-tickets job revokes every ticket on the order (feeds the door revocation list)', async () => {
  const { db } = await createTestDb();
  const ctx = await seed(db);
  const order = await paidOrder(db, ctx, 3);
  await issueTicketsForOrder(db, createTicketSigner(), { orderId: order.orderId });

  const before = await db.select().from(tickets).where(eq(tickets.orderId, order.orderId));
  assert.equal(before.length, 3);

  const { revoked } = await revokeTicketsForOrder(db, { orderId: order.orderId, organizationId: ctx.orgId });
  assert.equal(revoked, 3);
  const after = await db.select().from(tickets).where(eq(tickets.orderId, order.orderId));
  assert.ok(after.every((t) => t.status === 'REVOKED' && t.revokedAt != null));

  // Idempotent — a retry revokes nothing more.
  assert.equal((await revokeTicketsForOrder(db, { orderId: order.orderId, organizationId: ctx.orgId })).revoked, 0);
});

test('partial refund → PARTIALLY_REFUNDED (no revoke); a second partial completing it → REFUNDED', async () => {
  const { db } = await createTestDb();
  const ctx = await seed(db);
  const order = await paidOrder(db, ctx, 2);
  const half = Math.floor(order.amountCents / 2);
  const svc = refundSvc(db);

  const first = await svc.refundOrder({ orgId: ctx.orgId, orderId: order.orderId, amountCents: half, actorUserId: ctx.userId });
  assert.equal(first.orderStatus, 'PARTIALLY_REFUNDED');
  assert.equal((await db.select().from(outbox).where(eq(outbox.job, 'revoke-tickets'))).length, 0, 'no revoke on partial');

  const second = await svc.refundOrder({ orgId: ctx.orgId, orderId: order.orderId, actorUserId: ctx.userId });
  assert.equal(second.orderStatus, 'REFUNDED');
  assert.equal(second.amountCents, order.amountCents - half, 'refunds the remaining balance');
  assert.equal((await db.select().from(outbox).where(eq(outbox.job, 'revoke-tickets'))).length, 1, 'revoke on completion');
});

test('cannot over-refund: rejects amounts beyond the balance and a fully-refunded order', async () => {
  const { db } = await createTestDb();
  const ctx = await seed(db);
  const order = await paidOrder(db, ctx, 1);
  const svc = refundSvc(db);

  await assert.rejects(
    () => svc.refundOrder({ orgId: ctx.orgId, orderId: order.orderId, amountCents: order.amountCents + 1, actorUserId: ctx.userId }),
    /exceeds the remaining/i,
  );

  await svc.refundOrder({ orgId: ctx.orgId, orderId: order.orderId, actorUserId: ctx.userId });
  await assert.rejects(
    () => svc.refundOrder({ orgId: ctx.orgId, orderId: order.orderId, actorUserId: ctx.userId }),
    /not refundable/i,
  );
});

test('tenant scoping (INV-3): another org cannot refund this order', async () => {
  const { db } = await createTestDb();
  const ctx = await seed(db);
  const order = await paidOrder(db, ctx, 1);
  const [other] = await db.insert(organizations).values({ name: 'Other', slug: 'other' }).returning({ id: organizations.id });

  await assert.rejects(
    () => refundSvc(db).refundOrder({ orgId: other.id, orderId: order.orderId, actorUserId: ctx.userId }),
    /not found/i,
  );
  assert.equal(await orderStatus(db, order.orderId), 'PAID', 'untouched');
});

test('charge.refunded webhook reconciles to REFUNDED; dedup makes it exactly-once (F6)', async () => {
  const { db } = await createTestDb();
  const ctx = await seed(db);
  const order = await paidOrder(db, ctx, 2);
  const svc = refundSvc(db);

  const evt: SettlementEvent = {
    id: 'evt_refund_1',
    type: 'charge_refunded',
    rawType: 'charge.refunded',
    paymentIntentId: `pi_fake_${order.orderId}`,
    refund: { amountRefundedCents: order.amountCents, refundId: 're_dash_1' },
  };

  assert.deepEqual(await svc.handleChargeRefunded(evt), { status: 'applied' });
  assert.equal(await orderStatus(db, order.orderId), 'REFUNDED');
  // A refund row was booked for the dashboard-issued refund.
  const [pay] = await db.select().from(payments).where(eq(payments.orderId, order.orderId));
  assert.equal((await db.select().from(refunds).where(eq(refunds.paymentId, pay.id))).length, 1);

  // Replay → deduped, no second effect.
  assert.deepEqual(await svc.handleChargeRefunded(evt), { status: 'duplicate' });
});

test('event cancellation fully refunds every paid order (REFUNDED + revoke), idempotent on retry', async () => {
  const { db } = await createTestDb();
  const ctx = await seed(db);
  const o1 = await paidOrder(db, ctx, 1, 'k1');
  const o2 = await paidOrder(db, ctx, 2, 'k2');
  // The event is marked CANCELLED (as catalog.cancelEvent does) before the bulk-refund job runs.
  await db.update(events).set({ status: 'CANCELLED' }).where(eq(events.id, ctx.eventId));

  const run = () =>
    refundCancelledEventOrders(db, new FakeSettlementProvider(), {
      eventId: ctx.eventId,
      organizationId: ctx.orgId,
      actorUserId: ctx.userId,
    });

  assert.equal((await run()).refunded, 2);
  assert.equal(await orderStatus(db, o1.orderId), 'REFUNDED');
  assert.equal(await orderStatus(db, o2.orderId), 'REFUNDED');
  assert.equal((await db.select().from(outbox).where(eq(outbox.job, 'revoke-tickets'))).length, 2, 'both orders revoke');

  // pg-boss retry → nothing left to refund (already REFUNDED).
  assert.equal((await run()).refunded, 0);
});

test('a cancelled event cannot take new holds (createHold gate)', async () => {
  const { db } = await createTestDb();
  const ctx = await seed(db);
  await db.update(events).set({ status: 'CANCELLED' }).where(eq(events.id, ctx.eventId));
  await assert.rejects(
    () => orderingSvc(db).createHold({ eventId: ctx.eventId, lines: [{ ticketTypeId: ctx.ttId, qty: 1 }] }),
    /not on sale/i,
  );
});
