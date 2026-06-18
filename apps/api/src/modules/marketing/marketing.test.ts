import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { createTestDb } from '../../db/test-db';
import { organizations, users } from '../../db/schema/identity';
import { events, ticketTypes } from '../../db/schema/catalog';
import { ticketInventory, orders } from '../../db/schema/ordering';
import { marketingConsent, checkoutDemographics, funnelEvents } from '../../db/schema/marketing';
import { CatalogService } from '../catalog/catalog.service';
import { MarketingService } from './marketing.service';
import { OrderingService } from '../ordering/ordering.service';
import { FakeSettlementProvider } from '../settlement/fake-settlement.provider';
import type { SettlementEvent } from '../settlement/settlement-provider';

type Db = Awaited<ReturnType<typeof createTestDb>>['db'];
const PRICE = 5000; // $50.00

// Org / guest / event (PUBLISHED by default) / GA type with inventory — the minimum to exercise
// both the marketing seam directly and the full ordering→marketing capture path.
async function seed(db: Db, status: 'PUBLISHED' | 'DRAFT' = 'PUBLISHED', total = 100) {
  const [org] = await db
    .insert(organizations)
    .values({ name: 'Acme', slug: `acme-${randomUUID().slice(0, 8)}` })
    .returning({ id: organizations.id });
  const [user] = await db
    .insert(users)
    .values({ email: `buyer-${randomUUID().slice(0, 8)}@example.com`, status: 'GUEST' })
    .returning({ id: users.id });
  const [event] = await db
    .insert(events)
    .values({ organizationId: org.id, title: 'Show', slug: `show-${randomUUID().slice(0, 8)}`, currency: 'USD', status })
    .returning({ id: events.id });
  const [tt] = await db
    .insert(ticketTypes)
    .values({ eventId: event.id, organizationId: org.id, name: 'GA', priceCents: PRICE, currency: 'USD', quantityTotal: total })
    .returning({ id: ticketTypes.id });
  await db.insert(ticketInventory).values({ ticketTypeId: tt.id, total, sold: 0, held: 0 });
  return { orgId: org.id, userId: user.id, eventId: event.id, ttId: tt.id };
}

const mkMarketing = (db: Db) => new MarketingService(db, new CatalogService(db));

test('consent is append-only — grant then withdraw keeps both rows (HR-9)', async () => {
  const { db } = await createTestDb();
  const { orgId, userId } = await seed(db);
  const marketing = mkMarketing(db);

  await marketing.recordConsent({ organizationId: orgId, userId, channel: 'EMAIL', status: 'GRANTED', source: 'checkout_optin', proofText: 'Email me', ipAddress: '1.2.3.4' });
  await marketing.recordConsent({ organizationId: orgId, userId, channel: 'EMAIL', status: 'WITHDRAWN', source: 'preference_center' });

  const rows = await db.select().from(marketingConsent).where(eq(marketingConsent.userId, userId));
  assert.equal(rows.length, 2, 'both grant and withdrawal are retained (immutable history)');
  assert.ok(rows.some((r) => r.status === 'GRANTED' && r.ipAddress === '1.2.3.4'));
  assert.ok(rows.some((r) => r.status === 'WITHDRAWN'));
});

test('checkout demographics is one-per-order (idempotent on replay)', async () => {
  const { db } = await createTestDb();
  const catalog = new CatalogService(db);
  const marketing = new MarketingService(db, catalog);
  const ordering = new OrderingService(db, new FakeSettlementProvider(), catalog, marketing);
  const { userId, eventId, ttId } = await seed(db);

  const hold = await ordering.createHold({ eventId, lines: [{ ticketTypeId: ttId, qty: 1 }] });
  const order = await ordering.createOrder({ holdGroupId: hold.holdGroupId, buyerId: userId, idempotencyKey: 'idem-demo' });

  await marketing.recordCheckoutDemographics({ organizationId: (await firstOrgOf(db)).id, orderId: order.orderId, buyerId: userId, postalCode: '94110' });
  // Replay with different data must NOT create a second row or overwrite.
  await marketing.recordCheckoutDemographics({ organizationId: (await firstOrgOf(db)).id, orderId: order.orderId, buyerId: userId, postalCode: '99999' });

  const rows = await db.select().from(checkoutDemographics).where(eq(checkoutDemographics.orderId, order.orderId));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].postalCode, '94110', 'first write wins; replay is a no-op');
});

test('server funnel step resolves the tenant from the event; unknown event is skipped', async () => {
  const { db } = await createTestDb();
  const { orgId, eventId } = await seed(db);
  const marketing = mkMarketing(db);

  await marketing.recordServerFunnelEvent({ eventId, step: 'HOLD_CREATED', sessionId: 's1' });
  await marketing.recordServerFunnelEvent({ eventId: randomUUID(), step: 'HOLD_CREATED', sessionId: 's2' }); // unknown → skipped

  const rows = await db.select().from(funnelEvents);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].organizationId, orgId, 'org derived from the event, never trusted from caller');
});

test('client ingest rejects conversion steps and unpublished events; accepts a real view', async () => {
  const { db } = await createTestDb();
  const marketing = mkMarketing(db);
  const published = await seed(db, 'PUBLISHED');
  const draft = await seed(db, 'DRAFT');

  // A client may not self-report a conversion.
  await assert.rejects(
    () => marketing.ingestClientFunnelEvent({ eventId: published.eventId, step: 'PURCHASED' as never, sessionId: 's' }),
    /step must be one of/,
  );
  // A draft/unpublished event is not addressable.
  await assert.rejects(
    () => marketing.ingestClientFunnelEvent({ eventId: draft.eventId, step: 'EVENT_VIEWED', sessionId: 's' }),
    /event not found/,
  );
  // A real top-of-funnel view is recorded.
  await marketing.ingestClientFunnelEvent({ eventId: published.eventId, step: 'EVENT_VIEWED', sessionId: 's', utmSource: 'ig' });
  const rows = await db.select().from(funnelEvents).where(eq(funnelEvents.step, 'EVENT_VIEWED'));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].utmSource, 'ig');
});

test('checkout captures the funnel but NOT consent/demographics (guest checkout stays clean)', async () => {
  const { db } = await createTestDb();
  const catalog = new CatalogService(db);
  const marketing = new MarketingService(db, catalog);
  const ordering = new OrderingService(db, new FakeSettlementProvider(), catalog, marketing);
  const { userId, eventId, ttId } = await seed(db);

  const hold = await ordering.createHold({ eventId, lines: [{ ticketTypeId: ttId, qty: 1 }], sessionId: 'sess-1' });
  const order = await ordering.createOrder({
    holdGroupId: hold.holdGroupId,
    buyerId: userId,
    idempotencyKey: 'idem-full',
    sessionId: 'sess-1',
  });

  // The sale writes NO consent or demographics — those ride the account signup/profile and a
  // post-purchase nudge, never the checkout (decision 2026-06-17).
  assert.equal(
    (await db.select().from(marketingConsent).where(eq(marketingConsent.userId, userId))).length,
    0,
    'checkout records no consent',
  );
  assert.equal(
    (await db.select().from(checkoutDemographics).where(eq(checkoutDemographics.orderId, order.orderId))).length,
    0,
    'checkout records no demographics',
  );

  // Funnel so far: HOLD_CREATED + PAYMENT_STARTED (PURCHASED comes from the webhook).
  const holdStep = await db.select().from(funnelEvents).where(eq(funnelEvents.step, 'HOLD_CREATED'));
  assert.equal(holdStep.length, 1);
  let steps = (await db.select().from(funnelEvents).where(eq(funnelEvents.orderId, order.orderId))).map((r) => r.step);
  assert.ok(steps.includes('PAYMENT_STARTED'));

  // Settle the order via the webhook → PURCHASED conversion step is emitted server-side.
  const evt: SettlementEvent = {
    id: 'evt_ok',
    type: 'payment_succeeded',
    rawType: 'payment_intent.succeeded',
    paymentIntentId: `pi_fake_${order.orderId}`,
    amountCents: order.amountCents,
  };
  const res = await ordering.handleSettlementEvent(evt);
  assert.equal(res.status, 'finalized');

  steps = (await db.select().from(funnelEvents).where(eq(funnelEvents.orderId, order.orderId))).map((r) => r.step);
  assert.ok(steps.includes('PURCHASED'), 'conversion funnel step recorded on finalize');
});

test('post-purchase nudge records consent for the order buyer + organizer (HR-9)', async () => {
  const { db } = await createTestDb();
  const catalog = new CatalogService(db);
  const marketing = new MarketingService(db, catalog);
  const ordering = new OrderingService(db, new FakeSettlementProvider(), catalog, marketing);
  const { orgId, userId, eventId, ttId } = await seed(db);

  const hold = await ordering.createHold({ eventId, lines: [{ ticketTypeId: ttId, qty: 1 }] });
  const order = await ordering.createOrder({ holdGroupId: hold.holdGroupId, buyerId: userId, idempotencyKey: 'idem-nudge' });

  // The confirmation-page nudge: opt into EMAIL only.
  const res = await ordering.recordPostPurchaseConsent({
    orderId: order.orderId,
    channels: { email: true, sms: false },
    proofText: 'Get updates from this organizer',
    ipAddress: '5.5.5.5',
  });
  assert.deepEqual(res.channels, ['EMAIL']);

  const rows = await db.select().from(marketingConsent).where(eq(marketingConsent.userId, userId));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].organizationId, orgId, 'tied to the organizer the buyer purchased from');
  assert.equal(rows[0].channel, 'EMAIL');
  assert.equal(rows[0].status, 'GRANTED');
  assert.equal(rows[0].source, 'post_purchase_nudge');
});

// Helper: the single org seeded above (demographics test reuses it for the org id).
async function firstOrgOf(db: Db) {
  const [org] = await db.select({ id: organizations.id }).from(organizations);
  return org;
}
