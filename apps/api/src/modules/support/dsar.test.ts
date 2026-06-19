import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../../db/test-db';
import { organizations, users } from '../../db/schema/identity';
import { events, ticketTypes } from '../../db/schema/catalog';
import { holdGroups, orders, orderItems } from '../../db/schema/ordering';
import { tickets } from '../../db/schema/fulfillment';
import { marketingConsent } from '../../db/schema/marketing';
import { auditLog } from '../../db/schema/audit';
import { LocalDevSigner } from '../fulfillment/local-dev-signer.provider';
import { issueTicketsForOrder } from '../fulfillment/issue-tickets';
import { DsarService } from './dsar.service';
import { OrderReportingService } from '../ordering/reporting.service';
import { RefundService as SettlementRefundService } from '../settlement/refund.service';
import { FakeSettlementProvider } from '../settlement/fake-settlement.provider';

type Db = Awaited<ReturnType<typeof createTestDb>>['db'];

async function seed(db: Db) {
  const [org] = await db.insert(organizations).values({ name: 'Acme', slug: 'acme' }).returning({ id: organizations.id });
  const [buyer] = await db
    .insert(users)
    .values({ email: 'buyer@example.com', status: 'REGISTERED', name: 'Real Name', phone: '+15555550100', externalAuthId: 'clerk_abc' })
    .returning({ id: users.id });
  const [event] = await db
    .insert(events)
    .values({ organizationId: org.id, title: 'Show', slug: 'show', currency: 'USD', status: 'PUBLISHED' })
    .returning({ id: events.id });
  const [hg] = await db.insert(holdGroups).values({ eventId: event.id, status: 'CONVERTED' }).returning({ id: holdGroups.id });
  const [order] = await db
    .insert(orders)
    .values({
      holdGroupId: hg.id, buyerId: buyer.id, organizationId: org.id, eventId: event.id, status: 'PAID',
      subtotalCents: 5000, feeCents: 350, amountCents: 5350, currency: 'USD', idempotencyKey: `idem_${hg.id}`,
    })
    .returning({ id: orders.id });
  const [tt] = await db
    .insert(ticketTypes)
    .values({ eventId: event.id, organizationId: org.id, name: 'GA', priceCents: 5000, currency: 'USD', quantityTotal: 100 })
    .returning({ id: ticketTypes.id });
  await db.insert(orderItems).values({ orderId: order.id, ticketTypeId: tt.id, qty: 2, unitPriceCents: 5000 });
  await issueTicketsForOrder(db, new LocalDevSigner(), { orderId: order.id });
  // Give the tickets attendee PII to prove erasure scrubs it.
  await db.update(tickets).set({ attendeeName: 'Real Name', attendeeEmail: 'buyer@example.com' }).where(eq(tickets.orderId, order.id));
  await db.insert(marketingConsent).values({
    organizationId: org.id, userId: buyer.id, channel: 'EMAIL', status: 'GRANTED', source: 'preference_center',
  });
  return { orgId: org.id, buyerId: buyer.id };
}

const dsar = (db: Db) =>
  new DsarService(db, new OrderReportingService(db, new SettlementRefundService(db, new FakeSettlementProvider())));

test('DSAR export assembles the user’s PII across contexts + audits (INV-9)', async () => {
  const { db } = await createTestDb();
  const { buyerId } = await seed(db);
  const [agent] = await db.insert(users).values({ email: 'agent@p.test', status: 'REGISTERED' }).returning({ id: users.id });

  const out = await dsar(db).exportUser({ userId: buyerId, actorUserId: agent.id, ip: null });
  assert.equal(out.profile.email, 'buyer@example.com');
  assert.equal(out.orders.length, 1);
  assert.equal(out.tickets.length, 2);
  assert.equal(out.consent.length, 1);
  assert.equal(out.consent[0].status, 'GRANTED');

  const audits = await db.select().from(auditLog).where(eq(auditLog.action, 'pii.export'));
  assert.equal(audits.length, 1);
});

test('DSAR erase anonymizes the user in place + scrubs ticket attendee PII + audits', async () => {
  const { db } = await createTestDb();
  const { buyerId } = await seed(db);
  const [admin] = await db.insert(users).values({ email: 'admin@p.test', status: 'REGISTERED' }).returning({ id: users.id });

  const res = await dsar(db).eraseUser({ userId: buyerId, actorUserId: admin.id, ip: '1.2.3.4' });
  assert.equal(res.erased, true);
  assert.equal(res.ticketsScrubbed, 2);

  const [u] = await db.select().from(users).where(eq(users.id, buyerId));
  assert.equal(u.email, `anonymized+${buyerId}@deleted.invalid`);
  assert.equal(u.name, null);
  assert.equal(u.phone, null);
  assert.equal(u.externalAuthId, null);
  assert.ok(u.anonymizedAt instanceof Date);
  assert.ok(u.deletedAt instanceof Date);

  const tks = await db.select().from(tickets).where(eq(tickets.buyerId, buyerId));
  assert.ok(tks.every((t) => t.attendeeName === null && t.attendeeEmail === null), 'attendee PII scrubbed');
  // The signed token (no PII, HR-8) is left intact so the ticket still works at the door.
  assert.ok(tks.every((t) => !!t.token), 'tokens preserved');

  const audits = await db.select().from(auditLog).where(eq(auditLog.action, 'pii.erase'));
  assert.equal(audits.length, 1);
  assert.equal((audits[0].metadata as any).ticketsScrubbed, 2);
});
