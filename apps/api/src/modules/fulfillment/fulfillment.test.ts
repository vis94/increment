import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../../db/test-db';
import { organizations, users } from '../../db/schema/identity';
import { events, ticketTypes } from '../../db/schema/catalog';
import { holdGroups, orders, orderItems } from '../../db/schema/ordering';
import { signingKeys, tickets } from '../../db/schema/fulfillment';
import { outbox } from '../../db/schema/outbox';
import { LocalDevSigner } from './local-dev-signer.provider';
import { issueTicketsForOrder } from './issue-tickets';
import { parseCompactJws, verifyTicketToken } from './jws';

type Db = Awaited<ReturnType<typeof createTestDb>>['db'];

// Seed an org / buyer / published event / GA type, and a PAID order with the given line qtys.
async function seedPaidOrder(db: Db, lineQtys: number[]) {
  const [org] = await db.insert(organizations).values({ name: 'Acme', slug: 'acme' }).returning({ id: organizations.id });
  const [buyer] = await db
    .insert(users)
    .values({ email: 'buyer@example.com', status: 'GUEST' })
    .returning({ id: users.id });
  const [event] = await db
    .insert(events)
    .values({ organizationId: org.id, title: 'Show', slug: 'show', currency: 'USD', status: 'PUBLISHED' })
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

  for (const qty of lineQtys) {
    const [tt] = await db
      .insert(ticketTypes)
      .values({ eventId: event.id, organizationId: org.id, name: 'GA', priceCents: 5000, currency: 'USD', quantityTotal: 100 })
      .returning({ id: ticketTypes.id });
    await db.insert(orderItems).values({ orderId: order.id, ticketTypeId: tt.id, qty, unitPriceCents: 5000 });
  }
  return { orderId: order.id, eventId: event.id };
}

test('issue-tickets: one signed ticket per unit; tokens verify against the active public key', async () => {
  const { db } = await createTestDb();
  const signer = new LocalDevSigner();
  const { orderId } = await seedPaidOrder(db, [2, 1]); // total 3 units

  const { issued } = await issueTicketsForOrder(db, signer, { orderId });
  assert.equal(issued, 3);

  const rows = await db.select().from(tickets).where(eq(tickets.orderId, orderId));
  assert.equal(rows.length, 3);

  const active = await signer.getActiveKey();
  for (const t of rows) {
    assert.equal(t.status, 'ISSUED');
    assert.equal(t.kid, active.kid);
    assert.ok(t.token, 'ticket has a signed token');
    const parsed = parseCompactJws(t.token!);
    assert.ok(parsed, 'token is a well-formed compact JWS');
    assert.equal(parsed!.header.kid, active.kid);
    assert.equal(parsed!.payload.ticket_id, t.id);
    assert.equal(parsed!.payload.event_id, t.eventId);
    assert.ok(verifyTicketToken(parsed!, active.publicJwk), 'signature verifies offline');
  }

  // The signing key was registered for the JWKS endpoint / FK.
  const keys = await db.select().from(signingKeys).where(eq(signingKeys.kid, active.kid));
  assert.equal(keys.length, 1);
  assert.equal(keys[0].publicKey, active.publicJwk.x);
});

test('issue-tickets is idempotent — a retry re-issues nothing (F11, unique order_item+seq)', async () => {
  const { db } = await createTestDb();
  const signer = new LocalDevSigner();
  const { orderId } = await seedPaidOrder(db, [3]);

  const first = await issueTicketsForOrder(db, signer, { orderId });
  assert.equal(first.issued, 3);

  const second = await issueTicketsForOrder(db, signer, { orderId });
  assert.equal(second.issued, 0, 'no new tickets on retry');

  const rows = await db.select().from(tickets).where(eq(tickets.orderId, orderId));
  assert.equal(rows.length, 3, 'still exactly 3 tickets');

  // The send-confirmation chain is enqueued exactly once (on the issuing run, not the retry).
  const confirms = await db.select().from(outbox).where(eq(outbox.job, 'send-confirmation'));
  assert.equal(confirms.length, 1, 'send-confirmation chained once');
});

test('issue-tickets skips a non-PAID order (defensive no-op)', async () => {
  const { db } = await createTestDb();
  const signer = new LocalDevSigner();
  const { orderId } = await seedPaidOrder(db, [2]);
  await db.update(orders).set({ status: 'PENDING_PAYMENT' }).where(eq(orders.id, orderId));

  const { issued } = await issueTicketsForOrder(db, signer, { orderId });
  assert.equal(issued, 0);
  const rows = await db.select().from(tickets).where(eq(tickets.orderId, orderId));
  assert.equal(rows.length, 0);
});

test('issue-tickets tampered token fails verification', async () => {
  const { db } = await createTestDb();
  const signer = new LocalDevSigner();
  const { orderId } = await seedPaidOrder(db, [1]);
  await issueTicketsForOrder(db, signer, { orderId });

  const [t] = await db.select().from(tickets).where(eq(tickets.orderId, orderId));
  const active = await signer.getActiveKey();
  const parsed = parseCompactJws(t.token!)!;
  // Flip a byte in the signature.
  parsed.signature[0] ^= 0xff;
  assert.equal(verifyTicketToken(parsed, active.publicJwk), false);
});
