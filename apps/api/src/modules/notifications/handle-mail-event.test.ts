import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../../db/test-db';
import { notifications, emailSuppressions } from '../../db/schema/notifications';
import { ConsoleMailProvider } from './console-mail.provider';
import { handleMailEvent } from './handle-mail-event';

type Db = Awaited<ReturnType<typeof createTestDb>>['db'];

// A sent message awaiting a delivery webhook (correlated by the provider message id).
async function seedSent(db: Db, providerMessageId: string, kind = 'order_confirmation') {
  await db
    .insert(notifications)
    .values({ channel: 'EMAIL', kind, toAddress: 'buyer@example.com', status: 'SENT', providerMessageId });
}

test('a hard bounce marks the message BOUNCED and suppresses the address', async () => {
  const { db } = await createTestDb();
  await seedSent(db, 'msg_bounce');

  const res = await handleMailEvent(db, {
    type: 'bounced',
    email: 'Buyer@Example.com', // mixed case — must be normalized
    providerMessageId: 'msg_bounce',
    detail: 'mailbox_does_not_exist',
  });

  assert.equal(res.suppressed, true);
  assert.equal(res.notificationKind, 'order_confirmation');

  const [n] = await db.select().from(notifications).where(eq(notifications.providerMessageId, 'msg_bounce'));
  assert.equal(n.status, 'BOUNCED');

  const [s] = await db.select().from(emailSuppressions).where(eq(emailSuppressions.email, 'buyer@example.com'));
  assert.equal(s.reason, 'hard_bounce');
});

test('a complaint suppresses with reason=complaint', async () => {
  const { db } = await createTestDb();
  await seedSent(db, 'msg_spam');
  const res = await handleMailEvent(db, { type: 'complained', email: 'b@e.com', providerMessageId: 'msg_spam' });
  assert.equal(res.suppressed, true);
  const [s] = await db.select().from(emailSuppressions).where(eq(emailSuppressions.email, 'b@e.com'));
  assert.equal(s.reason, 'complaint');
});

test('a delivered event marks DELIVERED and does not suppress', async () => {
  const { db } = await createTestDb();
  await seedSent(db, 'msg_ok');
  const res = await handleMailEvent(db, { type: 'delivered', email: 'b@e.com', providerMessageId: 'msg_ok' });
  assert.equal(res.suppressed, false);
  const [n] = await db.select().from(notifications).where(eq(notifications.providerMessageId, 'msg_ok'));
  assert.equal(n.status, 'DELIVERED');
  const supp = await db.select().from(emailSuppressions).where(eq(emailSuppressions.email, 'b@e.com'));
  assert.equal(supp.length, 0);
});

test('a transient bounce ("other") is a no-op — never suppresses on a blip', async () => {
  const { db } = await createTestDb();
  const res = await handleMailEvent(db, { type: 'other', email: 'b@e.com', providerMessageId: 'whatever' });
  assert.equal(res.suppressed, false);
  assert.equal((await db.select().from(emailSuppressions)).length, 0);
});

test('suppression is idempotent (replayed bounce does not error)', async () => {
  const { db } = await createTestDb();
  await seedSent(db, 'msg_dup');
  await handleMailEvent(db, { type: 'bounced', email: 'b@e.com', providerMessageId: 'msg_dup' });
  await handleMailEvent(db, { type: 'bounced', email: 'b@e.com', providerMessageId: 'msg_dup' });
  assert.equal((await db.select().from(emailSuppressions).where(eq(emailSuppressions.email, 'b@e.com'))).length, 1);
});

test('a bounce with no matching notification still suppresses (no alert, safe no-op)', async () => {
  const { db } = await createTestDb();
  // No seedSent — the providerMessageId never matches a row (replay after archival / unknown id).
  const res = await handleMailEvent(db, { type: 'bounced', email: 'orphan@e.com', providerMessageId: 'msg_orphan' });
  assert.equal(res.suppressed, true);
  assert.equal(res.notificationKind, null, 'no row matched ⇒ no ticket-bearing alert fires');
  assert.equal((await db.select().from(emailSuppressions).where(eq(emailSuppressions.email, 'orphan@e.com'))).length, 1);
});

// The Console provider's verifyWebhook normalizes the Resend webhook JSON shape (no signature).
test('verifyWebhook normalizes Resend event shapes', () => {
  const mail = new ConsoleMailProvider();
  const make = (body: unknown) => mail.verifyWebhook(JSON.stringify(body), {});

  const bounced = make({ type: 'email.bounced', data: { email_id: 'e1', to: ['x@y.com'], bounce: { type: 'Permanent', subType: 'General' } } });
  assert.equal(bounced.type, 'bounced');
  assert.equal(bounced.email, 'x@y.com');
  assert.equal(bounced.providerMessageId, 'e1');

  assert.equal(make({ type: 'email.bounced', data: { to: ['x@y.com'], bounce: { type: 'Transient' } } }).type, 'other');
  assert.equal(make({ type: 'email.complained', data: { to: ['x@y.com'] } }).type, 'complained');
  assert.equal(make({ type: 'email.delivered', data: { to: ['x@y.com'] } }).type, 'delivered');
  assert.equal(make({ type: 'email.opened', data: { to: ['x@y.com'] } }).type, 'other');
});
