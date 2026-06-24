import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { NotFoundException } from '@nestjs/common';
import { createTestDb } from './db/test-db';
import { organizations, users } from './db/schema/identity';
import { events } from './db/schema/catalog';
import { holdGroups, orders } from './db/schema/ordering';
import { CatalogService } from './modules/catalog/catalog.service';
import { OrderReportingService } from './modules/ordering/reporting.service';
import { OrderRefundService } from './modules/ordering/refund.service';

// INV-3 — every domain row is tenant-scoped. The authz chokepoint (can()/PermissionsGuard) is
// covered in identity.test.ts; THIS suite is the second line of defense — it proves the org-scoped
// SERVICE/query paths themselves refuse to return or mutate another org's data, even if a caller
// somehow reached them with the wrong orgId. A cross-tenant attempt must look like "not found".

type Db = Awaited<ReturnType<typeof createTestDb>>['db'];

async function seedTwoOrgsWithData(db: Db) {
  const [orgA] = await db.insert(organizations).values({ name: 'Org A', slug: 'org-a' }).returning({ id: organizations.id });
  const [orgB] = await db.insert(organizations).values({ name: 'Org B', slug: 'org-b' }).returning({ id: organizations.id });
  const [buyer] = await db.insert(users).values({ email: 'buyer@example.com', status: 'GUEST' }).returning({ id: users.id });

  // An event owned by org A.
  const [eventA] = await db
    .insert(events)
    .values({ organizationId: orgA.id, title: 'A Show', slug: 'a-show', currency: 'USD', status: 'PUBLISHED' })
    .returning({ id: events.id, title: events.title });

  // A paid order owned by org A.
  const [hg] = await db.insert(holdGroups).values({ eventId: eventA.id, status: 'CONVERTED' }).returning({ id: holdGroups.id });
  const [orderA] = await db
    .insert(orders)
    .values({
      holdGroupId: hg.id,
      buyerId: buyer.id,
      organizationId: orgA.id,
      eventId: eventA.id,
      status: 'PAID',
      subtotalCents: 5000,
      feeCents: 350,
      amountCents: 5350,
      currency: 'USD',
      idempotencyKey: `idem_${hg.id}`,
    })
    .returning({ id: orders.id });

  return { orgA: orgA.id, orgB: orgB.id, eventA, orderA: orderA.id };
}

test('catalog: getEventDetail returns the owner org its event, denies another org (INV-3)', async () => {
  const { db } = await createTestDb();
  const { orgA, orgB, eventA } = await seedTwoOrgsWithData(db);
  const catalog = new CatalogService(db);

  const ownView = await catalog.getEventDetail(orgA, eventA.id);
  assert.equal(ownView.event.id, eventA.id, 'owner org can read its own event');

  await assert.rejects(() => catalog.getEventDetail(orgB, eventA.id), NotFoundException, 'org B cannot read org A’s event');
});

test('catalog: updateEvent cannot mutate another org’s event (INV-3)', async () => {
  const { db } = await createTestDb();
  const { orgB, eventA } = await seedTwoOrgsWithData(db);
  const catalog = new CatalogService(db);

  await assert.rejects(() => catalog.updateEvent(orgB, eventA.id, { title: 'Hijacked' }), NotFoundException);

  // The event title is untouched.
  const [row] = await db.select({ title: events.title }).from(events).where(eq(events.id, eventA.id));
  assert.equal(row.title, 'A Show', 'cross-tenant update made no change');
});

test('reporting: getOrderDetail returns null for another org’s order (INV-3)', async () => {
  const { db } = await createTestDb();
  const { orgA, orgB, orderA } = await seedTwoOrgsWithData(db);
  // Cross-tenant returns null at the scoped query before refunds are consulted; the positive path
  // needs a refund-totals stub.
  const reporting = new OrderReportingService(db, { refundedTotalsForOrders: async () => new Map() } as never);

  assert.ok(await reporting.getOrderDetail(orgA, orderA), 'owner org sees its order');
  assert.equal(await reporting.getOrderDetail(orgB, orderA), null, 'org B cannot see org A’s order');
});

test('refund: refundOrder refuses another org’s order before touching Stripe (INV-3)', async () => {
  const { db } = await createTestDb();
  const { orgB, orderA } = await seedTwoOrgsWithData(db);
  // Settlement dep is never reached — the org check throws first; a real call would mean a leak.
  const refunds = new OrderRefundService(db, {
    issueRefund: () => assert.fail('cross-tenant refund must not reach the settlement provider'),
  } as never);

  await assert.rejects(
    () => refunds.refundOrder({ orgId: orgB, orderId: orderA, actorUserId: 'someone', reason: 'test' }),
    NotFoundException,
  );
});
