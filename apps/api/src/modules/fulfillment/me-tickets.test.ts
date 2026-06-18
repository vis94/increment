import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from '../../db/test-db';
import { organizations, users } from '../../db/schema/identity';
import { events, ticketTypes } from '../../db/schema/catalog';
import { holdGroups, orders, orderItems } from '../../db/schema/ordering';
import { LocalDevSigner } from './local-dev-signer.provider';
import { issueTicketsForOrder } from './issue-tickets';
import { MeTicketsService } from './me-tickets.service';
import { CatalogService } from '../catalog/catalog.service';

type Db = Awaited<ReturnType<typeof createTestDb>>['db'];

async function seedPaidOrder(db: Db, qty: number) {
  const [org] = await db.insert(organizations).values({ name: 'Acme', slug: 'acme' }).returning({ id: organizations.id });
  const [buyer] = await db.insert(users).values({ email: 'buyer@example.com', status: 'REGISTERED' }).returning({ id: users.id });
  const [event] = await db
    .insert(events)
    .values({ organizationId: org.id, title: 'Night Show', slug: 'night', currency: 'USD', status: 'PUBLISHED', startsAt: new Date('2030-03-01T20:00:00Z') })
    .returning({ id: events.id });
  const [hg] = await db.insert(holdGroups).values({ eventId: event.id, status: 'CONVERTED' }).returning({ id: holdGroups.id });
  const [order] = await db
    .insert(orders)
    .values({
      holdGroupId: hg.id,
      buyerId: buyer.id,
      organizationId: org.id,
      eventId: event.id,
      status: 'PAID',
      subtotalCents: 5000,
      feeCents: 350,
      amountCents: 5350,
      currency: 'USD',
      idempotencyKey: `idem_${hg.id}`,
    })
    .returning({ id: orders.id });
  const [tt] = await db
    .insert(ticketTypes)
    .values({ eventId: event.id, organizationId: org.id, name: 'VIP', priceCents: 5000, currency: 'USD', quantityTotal: 100 })
    .returning({ id: ticketTypes.id });
  await db.insert(orderItems).values({ orderId: order.id, ticketTypeId: tt.id, qty, unitPriceCents: 5000 });
  return { orderId: order.id, buyerId: buyer.id };
}

test('my-tickets returns the buyer’s issued tickets with event/type labels and a QR data URL', async () => {
  const { db } = await createTestDb();
  const { orderId, buyerId } = await seedPaidOrder(db, 2);
  await issueTicketsForOrder(db, new LocalDevSigner(), { orderId });

  const list = await new MeTicketsService(db, new CatalogService(db)).tickets(buyerId);
  assert.equal(list.length, 2);
  for (const t of list) {
    assert.equal(t.eventTitle, 'Night Show');
    assert.equal(t.eventStartsAt, '2030-03-01T20:00:00.000Z');
    assert.equal(t.ticketTypeName, 'VIP');
    assert.equal(t.status, 'ISSUED');
    assert.ok(t.qrDataUrl?.startsWith('data:image/png;base64,'), 'scannable QR rendered');
  }
});

test('my-tickets is scoped to the authenticated buyer', async () => {
  const { db } = await createTestDb();
  const { orderId, buyerId } = await seedPaidOrder(db, 1);
  await issueTicketsForOrder(db, new LocalDevSigner(), { orderId });
  const [other] = await db.insert(users).values({ email: 'other@example.com', status: 'REGISTERED' }).returning({ id: users.id });

  assert.equal((await new MeTicketsService(db, new CatalogService(db)).tickets(buyerId)).length, 1);
  assert.equal((await new MeTicketsService(db, new CatalogService(db)).tickets(other.id)).length, 0);
});
