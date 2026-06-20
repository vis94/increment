import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from '../../db/test-db';
import {
  organizationMemberships,
  organizations,
  roles,
  users,
} from '../../db/schema/identity';
import { events, ticketTypes } from '../../db/schema/catalog';
import { ticketInventory } from '../../db/schema/ordering';
import { CatalogService } from './catalog.service';
import { OrderingService } from '../ordering/ordering.service';
import { OrderReportingService } from '../ordering/reporting.service';
import { MarketingService } from '../marketing/marketing.service';
import { RefundService as SettlementRefundService } from '../settlement/refund.service';
import { FakeSettlementProvider } from '../settlement/fake-settlement.provider';
import { listOrgMembers } from '../identity/org.service';

// Coverage for the Studio-dashboard backend adds: per-event inventory summaries, per-ticket-type
// inventory on the event detail, per-order money breakdown, and the accepted-members listing.

type Db = Awaited<ReturnType<typeof createTestDb>>['db'];

async function seed(db: Db) {
  const [org] = await db.insert(organizations).values({ name: 'Acme', slug: 'acme' }).returning({ id: organizations.id });
  const [other] = await db.insert(organizations).values({ name: 'Other', slug: 'other' }).returning({ id: organizations.id });
  const [user] = await db.insert(users).values({ email: 'buyer@example.com', status: 'GUEST' }).returning({ id: users.id });
  const [event] = await db
    .insert(events)
    .values({ organizationId: org.id, title: 'Show', slug: 'show', currency: 'USD', status: 'PUBLISHED' })
    .returning({ id: events.id });
  const [ga] = await db
    .insert(ticketTypes)
    .values({ eventId: event.id, organizationId: org.id, name: 'GA', priceCents: 5000, currency: 'USD', quantityTotal: 100 })
    .returning({ id: ticketTypes.id });
  const [vip] = await db
    .insert(ticketTypes)
    .values({ eventId: event.id, organizationId: org.id, name: 'VIP', priceCents: 15000, currency: 'USD', quantityTotal: 20 })
    .returning({ id: ticketTypes.id });
  await db.insert(ticketInventory).values({ ticketTypeId: ga.id, total: 100, sold: 0, held: 0 });
  await db.insert(ticketInventory).values({ ticketTypeId: vip.id, total: 20, sold: 0, held: 0 });
  return { orgId: org.id, otherOrgId: other.id, userId: user.id, eventId: event.id, gaId: ga.id, vipId: vip.id };
}

const orderingSvc = (db: Db) => {
  const catalog = new CatalogService(db);
  return new OrderingService(db, new FakeSettlementProvider(), catalog, new MarketingService(db, catalog));
};
const reportingSvc = (db: Db) =>
  new OrderReportingService(db, new SettlementRefundService(db, new FakeSettlementProvider()));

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

test('listEventSummaries rolls up capacity/sold across ticket types and is tenant-scoped (INV-3)', async () => {
  const { db } = await createTestDb();
  const ctx = await seed(db);
  await paidOrder(db, { eventId: ctx.eventId, ttId: ctx.gaId, userId: ctx.userId }, 3, 'ga3'); // 3 GA sold

  const catalog = new CatalogService(db);
  const summaries = await catalog.listEventSummaries(ctx.orgId);
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].eventId, ctx.eventId);
  assert.equal(summaries[0].capacity, 120); // 100 GA + 20 VIP
  assert.equal(summaries[0].sold, 3);
  assert.equal(summaries[0].available, 117);

  // Another org sees nothing of Acme's events.
  assert.deepEqual(await catalog.listEventSummaries(ctx.otherOrgId), []);
});

test('getEventDetail carries live inventory per ticket type', async () => {
  const { db } = await createTestDb();
  const ctx = await seed(db);
  await paidOrder(db, { eventId: ctx.eventId, ttId: ctx.vipId, userId: ctx.userId }, 2, 'vip2');

  const catalog = new CatalogService(db);
  const detail = await catalog.getEventDetail(ctx.orgId, ctx.eventId);
  const vip = detail.ticketTypes.find((t) => t.name === 'VIP')!;
  assert.equal(vip.inventory.total, 20);
  assert.equal(vip.inventory.sold, 2);
  assert.equal(vip.inventory.available, 18);
});

test('getOrderDetail returns the money breakdown + items, org-scoped (INV-3)', async () => {
  const { db } = await createTestDb();
  const ctx = await seed(db);
  const order = await paidOrder(db, { eventId: ctx.eventId, ttId: ctx.gaId, userId: ctx.userId }, 2, 'ga2');

  const reporting = reportingSvc(db);
  const detail = await reporting.getOrderDetail(ctx.orgId, order.orderId);
  assert.ok(detail);
  assert.equal(detail!.buyerEmail, 'buyer@example.com');
  assert.equal(detail!.subtotalCents, 10000); // 2 × $50
  assert.equal(detail!.amountCents, detail!.subtotalCents - detail!.discountCents + detail!.taxCents + detail!.feeCents);
  assert.equal(detail!.items.reduce((a, it) => a + it.qty, 0), 2);

  // A different org cannot read this order.
  assert.equal(await reporting.getOrderDetail(ctx.otherOrgId, order.orderId), null);
});

test('getTimeSeries zero-fills the window and buckets today’s sales (Tier-1 Pulse)', async () => {
  const { db } = await createTestDb();
  const ctx = await seed(db);
  await paidOrder(db, { eventId: ctx.eventId, ttId: ctx.gaId, userId: ctx.userId }, 2, 'ts1');

  const reporting = reportingSvc(db);
  const series = await reporting.getTimeSeries(ctx.orgId, { days: 7 });
  assert.equal(series.length, 7); // continuous, zero-filled
  const today = series[series.length - 1];
  assert.equal(today.orders, 1);
  assert.equal(today.tickets, 2);
  assert.equal(today.grossCents, 10000); // 2 × $50
  // Earlier days are empty.
  assert.equal(series[0].orders, 0);
  // Another org's series is all zeros.
  const other = await reporting.getTimeSeries(ctx.otherOrgId, { days: 7 });
  assert.equal(other.reduce((a, p) => a + p.orders, 0), 0);
});

test('getTicketTypeSales aggregates sold qty + gross per ticket type', async () => {
  const { db } = await createTestDb();
  const ctx = await seed(db);
  await paidOrder(db, { eventId: ctx.eventId, ttId: ctx.gaId, userId: ctx.userId }, 3, 'tts-ga');
  await paidOrder(db, { eventId: ctx.eventId, ttId: ctx.vipId, userId: ctx.userId }, 2, 'tts-vip');

  const reporting = reportingSvc(db);
  const rows = await reporting.getTicketTypeSales(ctx.orgId, { eventId: ctx.eventId });
  const ga = rows.find((r) => r.ticketTypeId === ctx.gaId)!;
  const vip = rows.find((r) => r.ticketTypeId === ctx.vipId)!;
  assert.equal(ga.soldQty, 3);
  assert.equal(ga.grossCents, 15000); // 3 × $50
  assert.equal(vip.soldQty, 2);
  assert.equal(vip.grossCents, 30000); // 2 × $150
});

test('listOrgMembers returns accepted members with their role key', async () => {
  const { db } = await createTestDb();
  const ctx = await seed(db);
  const [ownerRole] = await db
    .insert(roles)
    .values({ key: 'org.owner', name: 'Owner', scope: 'ORG' })
    .returning({ id: roles.id });
  await db
    .insert(organizationMemberships)
    .values({ userId: ctx.userId, organizationId: ctx.orgId, roleId: ownerRole.id });

  const members = await listOrgMembers(db, ctx.orgId);
  assert.equal(members.length, 1);
  assert.equal(members[0].email, 'buyer@example.com');
  assert.equal(members[0].roleKey, 'org.owner');

  assert.deepEqual(await listOrgMembers(db, ctx.otherOrgId), []);
});
