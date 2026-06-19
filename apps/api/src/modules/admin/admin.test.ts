import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../../db/test-db';
import { organizationMemberships, organizations, roles, users } from '../../db/schema/identity';
import { auditLog } from '../../db/schema/audit';
import { events, ticketTypes } from '../../db/schema/catalog';
import { ticketInventory } from '../../db/schema/ordering';
import { AdminService } from './admin.service';
import { InvitationsService } from '../identity/invitations.service';
import { ConnectService } from '../settlement/connect.service';
import { OrderingService } from '../ordering/ordering.service';
import { CatalogService } from '../catalog/catalog.service';
import { MarketingService } from '../marketing/marketing.service';
import { FakeSettlementProvider } from '../settlement/fake-settlement.provider';
import { ensureRolesSeeded } from '../identity/seed-roles';
import { buildPrincipal } from '../identity/authz.service';
import { can } from '../identity/principal';
import { ROLE } from '../identity/roles';
import { PERMISSIONS } from '../identity/permissions';

type Db = Awaited<ReturnType<typeof createTestDb>>['db'];

const PRICE = 5000;

// An org cleared to sell (charges enabled) with one published, in-stock event.
async function seedSellableOrg(db: Db) {
  const [org] = await db
    .insert(organizations)
    .values({ name: 'Acme', slug: 'acme', chargesEnabled: true, connectDetailsSubmitted: true })
    .returning({ id: organizations.id });
  const [buyer] = await db
    .insert(users)
    .values({ email: 'buyer@example.com', status: 'GUEST' })
    .returning({ id: users.id });
  const [event] = await db
    .insert(events)
    .values({ organizationId: org.id, title: 'Show', slug: 'show', currency: 'USD', status: 'DRAFT', startsAt: new Date('2030-01-01'), timezone: 'America/New_York' })
    .returning({ id: events.id });
  const [tt] = await db
    .insert(ticketTypes)
    .values({ eventId: event.id, organizationId: org.id, name: 'GA', priceCents: PRICE, currency: 'USD', quantityTotal: 100, status: 'ACTIVE' })
    .returning({ id: ticketTypes.id });
  await db.insert(ticketInventory).values({ ticketTypeId: tt.id, total: 100, sold: 0, held: 0 });
  return { orgId: org.id, buyerId: buyer.id, eventId: event.id, ttId: tt.id };
}

const adminSvc = (db: Db) =>
  new AdminService(db, new InvitationsService(db), new ConnectService(db, new FakeSettlementProvider()));
const catalogSvc = (db: Db) => new CatalogService(db);
const orderingSvc = (db: Db) => {
  const catalog = new CatalogService(db);
  return new OrderingService(db, new FakeSettlementProvider(), catalog, new MarketingService(db, catalog));
};

test('suspend halts publishing and new orders; unsuspend restores selling', async () => {
  const { db } = await createTestDb();
  const ctx = await seedSellableOrg(db);
  const admin = adminSvc(db);
  const catalog = catalogSvc(db);

  // Baseline: a cleared org can publish.
  await catalog.publishEvent(ctx.orgId, ctx.eventId);

  // Suspend → publish (re-publish) and new orders are blocked.
  const after = await admin.suspendOrg({ orgId: ctx.orgId, reason: 'fraud review', actorUserId: ctx.buyerId, ip: null });
  assert.ok(after.suspendedAt instanceof Date);
  assert.equal(after.suspendedReason, 'fraud review');

  await assert.rejects(() => catalog.publishEvent(ctx.orgId, ctx.eventId), /org\.suspended/);

  const ordering = orderingSvc(db);
  const hold = await ordering.createHold({ eventId: ctx.eventId, lines: [{ ticketTypeId: ctx.ttId, qty: 1 }] });
  await assert.rejects(
    () => ordering.createOrder({ holdGroupId: hold.holdGroupId, buyerId: ctx.buyerId, idempotencyKey: 'k1' }),
    /org\.suspended/,
  );

  // Unsuspend → selling works again.
  const restored = await admin.unsuspendOrg({ orgId: ctx.orgId, actorUserId: ctx.buyerId, ip: null });
  assert.equal(restored.suspendedAt, null);
  assert.equal(restored.suspendedReason, null);

  await catalog.publishEvent(ctx.orgId, ctx.eventId);
  const hold2 = await ordering.createHold({ eventId: ctx.eventId, lines: [{ ticketTypeId: ctx.ttId, qty: 1 }] });
  const order = await ordering.createOrder({ holdGroupId: hold2.holdGroupId, buyerId: ctx.buyerId, idempotencyKey: 'k2' });
  assert.ok(order.orderId);
});

test('fee override updates the org fee config and is reflected in the resolved fee', async () => {
  const { db } = await createTestDb();
  const ctx = await seedSellableOrg(db);
  const admin = adminSvc(db);
  await catalogSvc(db).publishEvent(ctx.orgId, ctx.eventId);

  // Default fee is the 7% platform default (org.feeBps null). Override to a flat 2% + 50c.
  await admin.overrideFee({ orgId: ctx.orgId, feeBps: 200, feeFlatCents: 50, actorUserId: ctx.buyerId, ip: null });
  const org = await admin.getOrganization(ctx.orgId);
  assert.equal(org.feeBps, 200);
  assert.equal(org.feeFlatCents, 50);

  // A new order picks up the override: 2% of 5000 + 50c = 150c.
  const ordering = orderingSvc(db);
  const hold = await ordering.createHold({ eventId: ctx.eventId, lines: [{ ticketTypeId: ctx.ttId, qty: 1 }] });
  const order = await ordering.createOrder({ holdGroupId: hold.holdGroupId, buyerId: ctx.buyerId, idempotencyKey: 'k1' });
  // amountCents = face (5000) + fee (150). (No tax: ticket not flagged taxable.)
  assert.equal(order.amountCents, 5000 + 150);

  // Clearing the override (null) falls back to the platform default.
  await admin.overrideFee({ orgId: ctx.orgId, feeBps: null, feeFlatCents: null, actorUserId: ctx.buyerId, ip: null });
  const cleared = await admin.getOrganization(ctx.orgId);
  assert.equal(cleared.feeBps, null);
  assert.equal(cleared.feeFlatCents, null);
});

test('every privileged admin action writes an audit row (INV-9)', async () => {
  const { db } = await createTestDb();
  const ctx = await seedSellableOrg(db);
  const admin = adminSvc(db);

  await admin.suspendOrg({ orgId: ctx.orgId, reason: 'r', actorUserId: ctx.buyerId, ip: '1.2.3.4' });
  await admin.unsuspendOrg({ orgId: ctx.orgId, actorUserId: ctx.buyerId, ip: null });
  await admin.overrideFee({ orgId: ctx.orgId, feeBps: 100, feeFlatCents: null, actorUserId: ctx.buyerId, ip: null });

  const all = await admin.listAudit({ organizationId: ctx.orgId });
  const actions = all.map((a) => a.action).sort();
  assert.deepEqual(actions, ['org.fee_override', 'org.suspend', 'org.unsuspend']);
  for (const row of all) {
    assert.equal(row.actorType, 'ADMIN');
    assert.equal(row.actorUserId, ctx.buyerId);
    assert.equal(row.targetType, 'organization');
    assert.equal(row.targetId, ctx.orgId);
  }
  // Filter by action narrows the result.
  const suspends = await admin.listAudit({ action: 'org.suspend' });
  assert.equal(suspends.length, 1);
  // Fee override records before/after for the trail.
  const fee = all.find((a) => a.action === 'org.fee_override')!;
  assert.deepEqual((fee.metadata as any).after, { feeBps: 100, feeFlatCents: null });
});

test('admin actions on a missing org 404 and write no audit row', async () => {
  const { db } = await createTestDb();
  const admin = adminSvc(db);
  await assert.rejects(
    () => admin.suspendOrg({ orgId: '00000000-0000-0000-0000-000000000000', reason: null, actorUserId: 'x', ip: null }),
    /not found/i,
  );
  assert.equal((await admin.listAudit({})).length, 0);
});

test('reset Connect clears the account binding when the balance is zero, and audits it', async () => {
  const { db } = await createTestDb();
  const ctx = await seedSellableOrg(db);
  await db
    .update(organizations)
    .set({ stripeAccountId: 'acct_stuck', chargesEnabled: true, payoutsEnabled: true })
    .where(eq(organizations.id, ctx.orgId));
  const [agent] = await db.insert(users).values({ email: 'admin@p.test', status: 'REGISTERED' }).returning({ id: users.id });

  const after = await adminSvc(db).resetConnect({ orgId: ctx.orgId, actorUserId: agent.id, ip: null });
  assert.equal(after.chargesEnabled, false, 'capabilities cleared so the org re-onboards fresh');

  const [org] = await db.select().from(organizations).where(eq(organizations.id, ctx.orgId));
  assert.equal(org.stripeAccountId, null);

  const audits = await db.select().from(auditLog).where(eq(auditLog.action, 'connect.reset'));
  assert.equal(audits.length, 1);
  assert.equal((audits[0].metadata as any).clearedAccountId, 'acct_stuck');
});

test('reset Connect refuses when the account still holds a balance (money-safety)', async () => {
  const { db } = await createTestDb();
  const ctx = await seedSellableOrg(db);
  await db.update(organizations).set({ stripeAccountId: 'acct_funds' }).where(eq(organizations.id, ctx.orgId));
  const [agent] = await db.insert(users).values({ email: 'admin@p.test', status: 'REGISTERED' }).returning({ id: users.id });

  // A settlement provider whose connected account still holds money.
  const provider = new FakeSettlementProvider();
  (provider as any).getAccountBalanceCents = async () => 4200;
  const admin = new AdminService(db, new InvitationsService(db), new ConnectService(db, provider));

  await assert.rejects(
    () => admin.resetConnect({ orgId: ctx.orgId, actorUserId: agent.id, ip: null }),
    /balance/i,
  );
  // Nothing cleared, nothing audited.
  const [org] = await db.select().from(organizations).where(eq(organizations.id, ctx.orgId));
  assert.equal(org.stripeAccountId, 'acct_funds');
  assert.equal((await db.select().from(auditLog).where(eq(auditLog.action, 'connect.reset'))).length, 0);
});

test('only platform.admin holds the org:* admin permissions (INV-6)', async () => {
  const { db } = await createTestDb();
  await ensureRolesSeeded(db);

  // An org owner — has org perms within its org, but NOT the platform admin keys.
  const ctx = await seedSellableOrg(db);
  const [owner] = await db.insert(users).values({ email: 'owner@acme.test', status: 'REGISTERED' }).returning({ id: users.id });
  const [ownerRole] = await db.select().from(roles).where(eq(roles.key, ROLE.ORG_OWNER)).limit(1);
  await db.insert(organizationMemberships).values({ userId: owner.id, organizationId: ctx.orgId, roleId: ownerRole.id });
  const ownerPrincipal = await buildPrincipal(db, { id: owner.id, email: 'owner@acme.test' });
  assert.equal(can(ownerPrincipal, PERMISSIONS.ORG_SUSPEND, ctx.orgId), false);
  assert.equal(can(ownerPrincipal, PERMISSIONS.ORG_FEE_OVERRIDE, ctx.orgId), false);
  assert.equal(can(ownerPrincipal, PERMISSIONS.AUDIT_VIEW), false);

  // A platform admin — spans all tenants, holds every permission.
  const [admin] = await db.insert(users).values({ email: 'admin@platform.test', status: 'REGISTERED' }).returning({ id: users.id });
  const [platformOrg] = await db.insert(organizations).values({ name: 'Platform', slug: 'platform' }).returning({ id: organizations.id });
  const [adminRole] = await db.select().from(roles).where(eq(roles.key, ROLE.PLATFORM_ADMIN)).limit(1);
  await db.insert(organizationMemberships).values({ userId: admin.id, organizationId: platformOrg.id, roleId: adminRole.id });
  const adminPrincipal = await buildPrincipal(db, { id: admin.id, email: 'admin@platform.test' });
  assert.equal(can(adminPrincipal, PERMISSIONS.ORG_SUSPEND, ctx.orgId), true);
  assert.equal(can(adminPrincipal, PERMISSIONS.ORG_VIEW_ALL), true);
  assert.equal(can(adminPrincipal, PERMISSIONS.AUDIT_VIEW), true);
});
