import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../../db/test-db';
import { organizations, users } from '../../db/schema/identity';
import { events, ticketTypes } from '../../db/schema/catalog';
import { holdGroups, orders, orderItems } from '../../db/schema/ordering';
import { tickets, ticketScans } from '../../db/schema/fulfillment';
import { LocalDevSigner } from './local-dev-signer.provider';
import { issueTicketsForOrder } from './issue-tickets';
import { FulfillmentService } from './fulfillment.service';
import { issueScanToken, resolveScanToken, revokeScanToken } from '../identity/scan-token.service';

type Db = Awaited<ReturnType<typeof createTestDb>>['db'];

// Seed an org/event and a PAID order with `qty` tickets, then issue them. Returns the org/event
// ids and the issued ticket rows (with their signed QR tokens).
async function seedIssued(db: Db, qty: number) {
  const signer = new LocalDevSigner();
  const [org] = await db.insert(organizations).values({ name: 'Acme', slug: 'acme' }).returning({ id: organizations.id });
  const [buyer] = await db.insert(users).values({ email: 'b@e.com', status: 'GUEST' }).returning({ id: users.id });
  const [event] = await db
    .insert(events)
    .values({ organizationId: org.id, title: 'Show', slug: 'show', currency: 'USD', status: 'PUBLISHED' })
    .returning({ id: events.id });
  const [hg] = await db.insert(holdGroups).values({ eventId: event.id, status: 'CONVERTED' }).returning({ id: holdGroups.id });
  const [order] = await db
    .insert(orders)
    .values({
      holdGroupId: hg.id, buyerId: buyer.id, organizationId: org.id, eventId: event.id, status: 'PAID',
      subtotalCents: qty * 5000, feeCents: 350, amountCents: qty * 5000 + 350, currency: 'USD', idempotencyKey: `k_${hg.id}`,
    })
    .returning({ id: orders.id });
  const [tt] = await db
    .insert(ticketTypes)
    .values({ eventId: event.id, organizationId: org.id, name: 'GA', priceCents: 5000, currency: 'USD', quantityTotal: 100 })
    .returning({ id: ticketTypes.id });
  await db.insert(orderItems).values({ orderId: order.id, ticketTypeId: tt.id, qty, unitPriceCents: 5000 });
  await issueTicketsForOrder(db, signer, { orderId: order.id });
  const issued = await db.select({ id: tickets.id, token: tickets.token }).from(tickets).where(eq(tickets.orderId, order.id));
  return { orgId: org.id, eventId: event.id, userId: buyer.id, tickets: issued };
}

test('online redeem: first scan ADMITTED, second scan DUPLICATE (INV-8)', async () => {
  const { db } = await createTestDb();
  const { orgId, eventId, tickets: tk } = await seedIssued(db, 1);
  const svc = new FulfillmentService(db);
  const token = tk[0].token!;

  const first = await svc.redeemOnline({ organizationId: orgId, eventId, token, device: 'gate-1' });
  assert.equal(first.result, 'ADMITTED');
  assert.ok(first.redeemedAt);

  const second = await svc.redeemOnline({ organizationId: orgId, eventId, token, device: 'gate-1' });
  assert.equal(second.result, 'DUPLICATE');

  // Both attempts are in the append-only scan log.
  const scans = await db.select().from(ticketScans).where(eq(ticketScans.ticketId, tk[0].id));
  assert.equal(scans.length, 2);
  const [t] = await db.select().from(tickets).where(eq(tickets.id, tk[0].id));
  assert.equal(t.status, 'REDEEMED');
});

test('revoked ticket is rejected (REVOKED)', async () => {
  const { db } = await createTestDb();
  const { orgId, eventId, tickets: tk } = await seedIssued(db, 1);
  const svc = new FulfillmentService(db);

  assert.equal(await svc.revokeTicket({ ticketId: tk[0].id, organizationId: orgId }), true);
  const out = await svc.redeemOnline({ organizationId: orgId, eventId, token: tk[0].token! });
  assert.equal(out.result, 'REVOKED');

  // And it shows in the revocation list for scanner sync.
  const list = await svc.getRevocationList({ organizationId: orgId, eventId });
  assert.equal(list.revoked.length, 1);
  assert.equal(list.revoked[0].ticketId, tk[0].id);
});

test('forged / tampered token is INVALID and never admitted', async () => {
  const { db } = await createTestDb();
  const { orgId, eventId, tickets: tk } = await seedIssued(db, 1);
  const svc = new FulfillmentService(db);

  // Tamper the signature segment.
  const parts = tk[0].token!.split('.');
  parts[2] = parts[2].slice(0, -2) + (parts[2].endsWith('AA') ? 'BB' : 'AA');
  const out = await svc.redeemOnline({ organizationId: orgId, eventId, token: parts.join('.') });
  assert.equal(out.result, 'INVALID');
  assert.equal(out.ticketId, null);
});

test('a token cannot be scanned against a different event (tenant isolation)', async () => {
  const { db } = await createTestDb();
  const { orgId, tickets: tk } = await seedIssued(db, 1);
  const svc = new FulfillmentService(db);
  const out = await svc.redeemOnline({ organizationId: orgId, eventId: crypto.randomUUID(), token: tk[0].token! });
  assert.equal(out.result, 'INVALID');
});

test('offline reconcile is first-scan-wins by gate time', async () => {
  const { db } = await createTestDb();
  const { orgId, eventId, tickets: tk } = await seedIssued(db, 1);
  const svc = new FulfillmentService(db);
  const token = tk[0].token!;
  const early = '2026-06-15T20:00:00.000Z';
  const late = '2026-06-15T20:05:00.000Z';

  const r1 = await svc.reconcileOffline({ organizationId: orgId, eventId, scans: [{ token, scannedAt: early, device: 'door-A' }] });
  assert.equal(r1.results[0].result, 'ADMITTED');

  // A later offline scan of the same ticket loses — the earlier scan already won.
  const r2 = await svc.reconcileOffline({ organizationId: orgId, eventId, scans: [{ token, scannedAt: late, device: 'door-B' }] });
  assert.equal(r2.results[0].result, 'DUPLICATE');

  const [t] = await db.select().from(tickets).where(eq(tickets.id, tk[0].id));
  assert.equal(t.redeemedAt?.toISOString(), early, 'redeemed_at is the earliest scan');
  assert.equal(t.redeemedByDevice, 'door-A');
});

test('getJwks exposes the active public key for offline verification', async () => {
  const { db } = await createTestDb();
  await seedIssued(db, 1);
  const svc = new FulfillmentService(db);
  const { keys } = await svc.getJwks();
  assert.equal(keys.length, 1);
  assert.equal(keys[0].kty, 'OKP');
  assert.equal(keys[0].crv, 'Ed25519');
  assert.equal(keys[0].alg, 'EdDSA');
  assert.ok(keys[0].kid && keys[0].x);
});

test('scan token resolves to its event scope; revoke and expiry make it unusable', async () => {
  const { db } = await createTestDb();
  const { orgId, eventId, userId } = await seedIssued(db, 1);

  const { id, token } = await issueScanToken(db, { organizationId: orgId, eventId, createdByUserId: userId, label: 'Main gate' });
  const scope = await resolveScanToken(db, token);
  assert.ok(scope);
  assert.equal(scope!.organizationId, orgId);
  assert.equal(scope!.eventId, eventId);

  // Garbage / non-scan bearer ⇒ null.
  assert.equal(await resolveScanToken(db, 'not-a-scan-token'), null);

  // Revoked ⇒ null.
  assert.equal(await revokeScanToken(db, { id, organizationId: orgId }), true);
  assert.equal(await resolveScanToken(db, token), null);

  // Expired ⇒ null.
  const expired = await issueScanToken(db, { organizationId: orgId, eventId, createdByUserId: userId, expiresAt: new Date(Date.now() - 1000) });
  assert.equal(await resolveScanToken(db, expired.token), null);
});
