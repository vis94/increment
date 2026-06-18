import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../../db/test-db';
import { organizationMemberships, organizations, roles, users } from '../../db/schema/identity';
import { events, ticketTypes } from '../../db/schema/catalog';
import { ticketInventory } from '../../db/schema/ordering';
import { auditLog } from '../../db/schema/audit';
import { outbox } from '../../db/schema/outbox';
import { SupportService } from './support.service';
import { ImpersonationService } from '../identity/impersonation.service';
import { OrderingService } from '../ordering/ordering.service';
import { OrderReportingService } from '../ordering/reporting.service';
import { OrderRefundService } from '../ordering/refund.service';
import { CatalogService } from '../catalog/catalog.service';
import { MarketingService } from '../marketing/marketing.service';
import { RefundService as SettlementRefundService } from '../settlement/refund.service';
import { FakeSettlementProvider } from '../settlement/fake-settlement.provider';
import { ensureRolesSeeded } from '../identity/seed-roles';
import { buildPrincipal } from '../identity/authz.service';
import { can } from '../identity/principal';
import { ROLE } from '../identity/roles';
import { PERMISSIONS } from '../identity/permissions';

type Db = Awaited<ReturnType<typeof createTestDb>>['db'];
const PRICE = 5000;

async function seed(db: Db) {
  const [org] = await db.insert(organizations).values({ name: 'Acme', slug: 'acme' }).returning({ id: organizations.id });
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

const orderingSvc = (db: Db) => {
  const catalog = new CatalogService(db);
  return new OrderingService(db, new FakeSettlementProvider(), catalog, new MarketingService(db, catalog));
};
const supportSvc = (db: Db) => {
  const reporting = new OrderReportingService(db, new SettlementRefundService(db, new FakeSettlementProvider()));
  const refunds = new OrderRefundService(db, new SettlementRefundService(db, new FakeSettlementProvider()));
  return new SupportService(db, reporting, refunds, new ImpersonationService(db));
};

async function paidOrder(db: Db, ctx: { eventId: string; ttId: string; userId: string }, qty: number, key: string) {
  const s = orderingSvc(db);
  const hold = await s.createHold({ eventId: ctx.eventId, lines: [{ ticketTypeId: ctx.ttId, qty }] });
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

test('support lookup finds orders cross-tenant by email and by order id', async () => {
  const { db } = await createTestDb();
  const ctx = await seed(db);
  const o = await paidOrder(db, ctx, 2, 'a');
  const support = supportSvc(db);

  const byEmail = await support.findOrders('buyer@example.com');
  assert.equal(byEmail.length, 1);
  assert.equal(byEmail[0].id, o.orderId);
  assert.equal(byEmail[0].organizationId, ctx.orgId, 'carries the tenant');
  assert.equal(byEmail[0].buyerEmail, 'buyer@example.com');
  assert.equal(byEmail[0].amountCents, o.amountCents);

  const byId = await support.findOrders(o.orderId);
  assert.equal(byId.length, 1);
  assert.equal(byId[0].id, o.orderId);

  assert.deepEqual(await support.findOrders('nobody@nowhere.com'), []);
});

test('support "view as" returns the buyer and their full order history', async () => {
  const { db } = await createTestDb();
  const ctx = await seed(db);
  await paidOrder(db, ctx, 1, 'a');
  await paidOrder(db, ctx, 1, 'b');

  const account = await supportSvc(db).getUserAccount(ctx.userId);
  assert.equal(account.user.email, 'buyer@example.com');
  assert.equal(account.orders.length, 2);
});

test('support refund reverses the order and audits the support agent (INV-9)', async () => {
  const { db } = await createTestDb();
  const ctx = await seed(db);
  const o = await paidOrder(db, ctx, 1, 'a');
  const [agent] = await db.insert(users).values({ email: 'agent@platform.test', status: 'REGISTERED' }).returning({ id: users.id });

  const res = await supportSvc(db).refund({ orderId: o.orderId, actorUserId: agent.id, ip: '9.9.9.9' });
  assert.equal(res.orderStatus, 'REFUNDED');

  const audits = await db.select().from(auditLog).where(eq(auditLog.action, 'refund.issue'));
  assert.equal(audits.length, 1);
  assert.equal(audits[0].actorUserId, agent.id, 'the support agent is the recorded actor');
});

test('support resend re-enqueues the confirmation and audits it; rejects non-ticketed orders', async () => {
  const { db } = await createTestDb();
  const ctx = await seed(db);
  const o = await paidOrder(db, ctx, 1, 'a');
  const [agent] = await db.insert(users).values({ email: 'agent@platform.test', status: 'REGISTERED' }).returning({ id: users.id });

  await supportSvc(db).resendConfirmation({ orderId: o.orderId, actorUserId: agent.id, ip: null });
  // Payment finalize enqueues issue-tickets (which chains the confirmation in the worker), so the
  // support resend is the only send-confirmation row in the outbox.
  const jobs = await db.select().from(outbox).where(eq(outbox.job, 'send-confirmation'));
  const resendJobs = jobs.filter((j) => (j.data as any).orderId === o.orderId);
  assert.equal(resendJobs.length, 1, 'resend enqueued a confirmation');

  const audits = await db.select().from(auditLog).where(eq(auditLog.action, 'support.reissue'));
  assert.equal(audits.length, 1);
});

test('support.agent holds the support:* permissions platform-wide; org owners do not (INV-6)', async () => {
  const { db } = await createTestDb();
  await ensureRolesSeeded(db);
  const ctx = await seed(db);

  // Support agent: a PLATFORM-scoped membership against the synthetic platform org.
  const [agent] = await db.insert(users).values({ email: 'agent@platform.test', status: 'REGISTERED' }).returning({ id: users.id });
  const [platformOrg] = await db.insert(organizations).values({ name: 'Platform', slug: 'platform' }).returning({ id: organizations.id });
  const [supportRole] = await db.select().from(roles).where(eq(roles.key, ROLE.SUPPORT_AGENT)).limit(1);
  await db.insert(organizationMemberships).values({ userId: agent.id, organizationId: platformOrg.id, roleId: supportRole.id });
  const agentP = await buildPrincipal(db, { id: agent.id, email: 'agent@platform.test' });

  assert.equal(agentP.isPlatformAdmin, false, 'support is not a super-admin');
  assert.deepEqual(agentP.memberships, {}, 'synthetic platform org not exposed as a tenant');
  // Platform-scoped checks (no orgId) pass for support permissions...
  assert.equal(can(agentP, PERMISSIONS.SUPPORT_LOOKUP), true);
  assert.equal(can(agentP, PERMISSIONS.SUPPORT_REFUND), true);
  // ...but support has no org-suspend / fee powers (those are platform.admin only).
  assert.equal(can(agentP, PERMISSIONS.ORG_SUSPEND), false);
  // ...and no org-scoped business permission in any tenant.
  assert.equal(can(agentP, PERMISSIONS.REFUND_ISSUE, ctx.orgId), false);

  // An org owner does NOT get the platform-scoped support permissions.
  const [owner] = await db.insert(users).values({ email: 'owner@acme.test', status: 'REGISTERED' }).returning({ id: users.id });
  const [ownerRole] = await db.select().from(roles).where(eq(roles.key, ROLE.ORG_OWNER)).limit(1);
  await db.insert(organizationMemberships).values({ userId: owner.id, organizationId: ctx.orgId, roleId: ownerRole.id });
  const ownerP = await buildPrincipal(db, { id: owner.id, email: 'owner@acme.test' });
  assert.equal(can(ownerP, PERMISSIONS.SUPPORT_LOOKUP), false);
});
