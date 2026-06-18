import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from '../../db/test-db';
import { organizations, users } from '../../db/schema/identity';
import { events, ticketTypes } from '../../db/schema/catalog';
import { ticketInventory } from '../../db/schema/ordering';
import { disputes, payouts } from '../../db/schema/settlement';
import { OrderingService } from '../ordering/ordering.service';
import { CatalogService } from '../catalog/catalog.service';
import { MarketingService } from '../marketing/marketing.service';
import { SettlementWebhookService } from './settlement-webhook.service';
import { FakeSettlementProvider } from './fake-settlement.provider';
import type { SettlementEvent } from './settlement-provider';

const PRICE = 5000;
type Db = Awaited<ReturnType<typeof createTestDb>>['db'];

async function seed(db: Db) {
  const [org] = await db
    .insert(organizations)
    .values({ name: 'Acme', slug: 'acme', stripeAccountId: 'acct_acme' })
    .returning({ id: organizations.id });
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

async function paidOrder(db: Db, ctx: { eventId: string; ttId: string; userId: string }, key = 'k') {
  const catalog = new CatalogService(db);
  const s = new OrderingService(db, new FakeSettlementProvider(), catalog, new MarketingService(db, catalog));
  const hold = await s.createHold({ eventId: ctx.eventId, lines: [{ ticketTypeId: ctx.ttId, qty: 1 }] });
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

test('charge.dispute.* ingests then upserts the dispute on the matching payment; deduped', async () => {
  const { db } = await createTestDb();
  const ctx = await seed(db);
  const order = await paidOrder(db, ctx);
  const svc = new SettlementWebhookService(db);

  const evt = (id: string, status: 'NEEDS_RESPONSE' | 'LOST' | 'WON'): SettlementEvent => ({
    id,
    type: 'dispute_updated',
    rawType: 'charge.dispute.created',
    paymentIntentId: `pi_fake_${order.orderId}`,
    dispute: { id: 'dp_1', paymentIntentId: `pi_fake_${order.orderId}`, amountCents: order.amountCents, currency: 'usd', status },
  });

  assert.deepEqual(await svc.handleOpsEvent(evt('evt_d1', 'NEEDS_RESPONSE')), { status: 'applied' });
  const first = await db.select().from(disputes);
  assert.equal(first.length, 1);
  assert.equal(first[0].providerDisputeId, 'dp_1');
  assert.equal(first[0].status, 'NEEDS_RESPONSE');

  // A later lifecycle event for the same dispute upserts the row (not a duplicate).
  assert.deepEqual(await svc.handleOpsEvent(evt('evt_d2', 'LOST')), { status: 'applied' });
  const after = await db.select().from(disputes);
  assert.equal(after.length, 1, 'upserted on provider_dispute_id');
  assert.equal(after[0].status, 'LOST');

  // Same event id replayed → deduped.
  assert.deepEqual(await svc.handleOpsEvent(evt('evt_d2', 'WON')), { status: 'duplicate' });
});

test('dispute on a charge we do not have is ignored', async () => {
  const { db } = await createTestDb();
  const svc = new SettlementWebhookService(db);
  const r = await svc.handleOpsEvent({
    id: 'evt_x',
    type: 'dispute_updated',
    rawType: 'charge.dispute.created',
    paymentIntentId: 'pi_nope',
    dispute: { id: 'dp_x', paymentIntentId: 'pi_nope', amountCents: 100, currency: 'usd', status: 'NEEDS_RESPONSE' },
  });
  assert.deepEqual(r, { status: 'ignored' });
});

test('payout.* maps connected account → org, upserts, and lists; deduped', async () => {
  const { db } = await createTestDb();
  const ctx = await seed(db);
  const svc = new SettlementWebhookService(db);

  const evt = (id: string, status: 'IN_TRANSIT' | 'PAID' | 'FAILED'): SettlementEvent => ({
    id,
    type: 'payout_updated',
    rawType: 'payout.paid',
    connectedAccountId: 'acct_acme',
    payout: { id: 'po_1', amountCents: 9000, currency: 'usd', status },
  });

  assert.deepEqual(await svc.handleOpsEvent(evt('evt_p1', 'IN_TRANSIT')), { status: 'applied' });
  assert.deepEqual(await svc.handleOpsEvent(evt('evt_p2', 'PAID')), { status: 'applied' });
  const rows = await db.select().from(payouts);
  assert.equal(rows.length, 1, 'upserted on provider_payout_id');
  assert.equal(rows[0].status, 'PAID');
  assert.equal(rows[0].organizationId, ctx.orgId);

  const list = await svc.listPayouts(ctx.orgId);
  assert.equal(list.length, 1);
  assert.equal(list[0].amountCents, 9000);

  assert.deepEqual(await svc.handleOpsEvent(evt('evt_p2', 'FAILED')), { status: 'duplicate' });
});

test('payout for an account we do not track is ignored', async () => {
  const { db } = await createTestDb();
  const svc = new SettlementWebhookService(db);
  const r = await svc.handleOpsEvent({
    id: 'evt_pp',
    type: 'payout_updated',
    rawType: 'payout.paid',
    connectedAccountId: 'acct_unknown',
    payout: { id: 'po_z', amountCents: 1, currency: 'usd', status: 'PAID' },
  });
  assert.deepEqual(r, { status: 'ignored' });
});

test('Fake provider normalizes charge.dispute.* and payout.* webhooks', async () => {
  const p = new FakeSettlementProvider();
  const d = p.verifyWebhook(
    JSON.stringify({
      id: 'evt_d',
      type: 'charge.dispute.created',
      data: { object: { id: 'dp_9', payment_intent: 'pi_9', amount: 2500, currency: 'usd', status: 'needs_response' } },
    }),
    undefined,
  );
  assert.equal(d.type, 'dispute_updated');
  assert.equal(d.dispute?.status, 'NEEDS_RESPONSE');
  assert.equal(d.dispute?.amountCents, 2500);

  const po = p.verifyWebhook(
    JSON.stringify({
      id: 'evt_p',
      type: 'payout.paid',
      account: 'acct_z',
      data: { object: { id: 'po_9', amount: 7000, currency: 'usd', status: 'paid' } },
    }),
    undefined,
  );
  assert.equal(po.type, 'payout_updated');
  assert.equal(po.connectedAccountId, 'acct_z');
  assert.equal(po.payout?.status, 'PAID');
});
