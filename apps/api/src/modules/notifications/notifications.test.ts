import { test } from 'node:test';
import assert from 'node:assert/strict';
import { and, eq } from 'drizzle-orm';
import { createTestDb } from '../../db/test-db';
import { organizations, users } from '../../db/schema/identity';
import { events, ticketTypes } from '../../db/schema/catalog';
import { holdGroups, orders, orderItems } from '../../db/schema/ordering';
import { notifications, emailSuppressions } from '../../db/schema/notifications';
import { LocalDevSigner } from '../fulfillment/local-dev-signer.provider';
import { issueTicketsForOrder } from '../fulfillment/issue-tickets';
import { ConsoleMailProvider } from './console-mail.provider';
import { sendOrderConfirmation } from './send-confirmation';

type Db = Awaited<ReturnType<typeof createTestDb>>['db'];

async function seedPaidOrder(db: Db, qty: number) {
  const [org] = await db.insert(organizations).values({ name: 'Acme', slug: 'acme' }).returning({ id: organizations.id });
  const [buyer] = await db
    .insert(users)
    .values({ email: 'buyer@example.com', status: 'GUEST' })
    .returning({ id: users.id });
  const [event] = await db
    .insert(events)
    .values({ organizationId: org.id, title: 'Night Show', slug: 'night', currency: 'USD', status: 'PUBLISHED' })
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
      subtotalCents: qty * 5000,
      feeCents: 350,
      amountCents: qty * 5000 + 350,
      currency: 'USD',
      idempotencyKey: `idem_${hg.id}`,
    })
    .returning({ id: orders.id });
  const [tt] = await db
    .insert(ticketTypes)
    .values({ eventId: event.id, organizationId: org.id, name: 'GA', priceCents: 5000, currency: 'USD', quantityTotal: 100 })
    .returning({ id: ticketTypes.id });
  await db.insert(orderItems).values({ orderId: order.id, ticketTypeId: tt.id, qty, unitPriceCents: 5000 });
  return { orderId: order.id, buyerEmail: 'buyer@example.com' };
}

test('send-confirmation emails the buyer with one QR attachment per ticket; logs SENT', async () => {
  const { db } = await createTestDb();
  const signer = new LocalDevSigner();
  const mail = new ConsoleMailProvider();
  const { orderId, buyerEmail } = await seedPaidOrder(db, 2);
  await issueTicketsForOrder(db, signer, { orderId });

  const { sent } = await sendOrderConfirmation(db, mail, { orderId });
  assert.equal(sent, true);
  assert.equal(mail.sent.length, 1);
  assert.equal(mail.sent[0].to, buyerEmail);
  assert.equal(mail.sent[0].attachments?.length, 2, 'one QR per ticket');
  assert.match(mail.sent[0].subject, /Night Show/);

  const [n] = await db
    .select()
    .from(notifications)
    .where(and(eq(notifications.orderId, orderId), eq(notifications.kind, 'order_confirmation')));
  assert.equal(n.status, 'SENT');
  assert.ok(n.providerMessageId);
  assert.ok(n.sentAt);
});

test('send-confirmation is idempotent — a retry sends no second email (unique order+kind)', async () => {
  const { db } = await createTestDb();
  const signer = new LocalDevSigner();
  const mail = new ConsoleMailProvider();
  const { orderId } = await seedPaidOrder(db, 1);
  await issueTicketsForOrder(db, signer, { orderId });

  const first = await sendOrderConfirmation(db, mail, { orderId });
  assert.equal(first.sent, true);
  const second = await sendOrderConfirmation(db, mail, { orderId });
  assert.equal(second.sent, false);
  assert.equal(second.skipped, 'already sent');
  assert.equal(mail.sent.length, 1, 'exactly one email');

  const rows = await db
    .select()
    .from(notifications)
    .where(and(eq(notifications.orderId, orderId), eq(notifications.kind, 'order_confirmation')));
  assert.equal(rows.length, 1);
});

test('send-confirmation throws if tickets are not issued yet (defensive — chain not yet run)', async () => {
  const { db } = await createTestDb();
  const mail = new ConsoleMailProvider();
  const { orderId } = await seedPaidOrder(db, 1); // no issueTicketsForOrder

  await assert.rejects(() => sendOrderConfirmation(db, mail, { orderId }), /no tickets yet/);
  assert.equal(mail.sent.length, 0);
});

test('a FAILED send is re-driven on retry (notification row reused, not duplicated)', async () => {
  const { db } = await createTestDb();
  const signer = new LocalDevSigner();
  const { orderId } = await seedPaidOrder(db, 1);
  await issueTicketsForOrder(db, signer, { orderId });

  // First attempt: the provider throws → notification recorded FAILED.
  const flaky = new ConsoleMailProvider();
  flaky.send = async () => {
    throw new Error('smtp down');
  };
  await assert.rejects(() => sendOrderConfirmation(db, flaky, { orderId }), /smtp down/);
  const [failed] = await db
    .select()
    .from(notifications)
    .where(and(eq(notifications.orderId, orderId), eq(notifications.kind, 'order_confirmation')));
  assert.equal(failed.status, 'FAILED');

  // Retry with a working provider: same row flips to SENT, no duplicate.
  const ok = new ConsoleMailProvider();
  const res = await sendOrderConfirmation(db, ok, { orderId });
  assert.equal(res.sent, true);
  const rows = await db
    .select()
    .from(notifications)
    .where(and(eq(notifications.orderId, orderId), eq(notifications.kind, 'order_confirmation')));
  assert.equal(rows.length, 1, 'reused the FAILED row');
  assert.equal(rows[0].status, 'SENT');
});

test('send-confirmation does NOT email a suppressed (hard-bounced) address', async () => {
  const { db } = await createTestDb();
  const signer = new LocalDevSigner();
  const mail = new ConsoleMailProvider();
  const { orderId, buyerEmail } = await seedPaidOrder(db, 1);
  await issueTicketsForOrder(db, signer, { orderId });

  // The buyer's address previously hard-bounced.
  await db.insert(emailSuppressions).values({ email: buyerEmail, reason: 'hard_bounce' });

  const res = await sendOrderConfirmation(db, mail, { orderId });
  assert.equal(res.sent, false);
  assert.equal(res.skipped, 'recipient suppressed');
  assert.equal(mail.sent.length, 0, 'no email sent to a suppressed address');

  const [row] = await db
    .select()
    .from(notifications)
    .where(and(eq(notifications.orderId, orderId), eq(notifications.kind, 'order_confirmation')));
  assert.equal(row.status, 'FAILED');
  assert.match(row.error ?? '', /suppressed/);
});
