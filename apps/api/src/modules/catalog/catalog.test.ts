import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../../db/test-db';
import { organizations, users } from '../../db/schema/identity';
import { events as eventsTable, ticketTypes } from '../../db/schema/catalog';
import { ticketInventory } from '../../db/schema/ordering';
import { auditLog } from '../../db/schema/audit';
import { outbox } from '../../db/schema/outbox';
import { CatalogService } from './catalog.service';

type Db = Awaited<ReturnType<typeof createTestDb>>['db'];

// Orgs default to a CLEARED Connect account (charges_enabled) so publish-path tests exercise the
// happy path; the gate itself is covered by its own test below with an un-onboarded org.
async function makeOrg(db: Db, slug = 'acme') {
  const [org] = await db
    .insert(organizations)
    .values({ name: 'Acme', slug, stripeAccountId: `acct_${slug}`, chargesEnabled: true })
    .returning({ id: organizations.id });
  return org.id;
}

// A complete, publishable event (start time + timezone + one active ticket type).
async function publishableEvent(db: Db, svc: CatalogService, orgId: string) {
  const event = await svc.createEvent(orgId, {
    title: 'Summer Fest',
    slug: 'summer-fest',
    startsAt: '2026-08-01T19:00:00Z',
    timezone: 'America/Los_Angeles',
  });
  const tt = await svc.createTicketType(orgId, event.id, {
    name: 'GA',
    priceCents: 5000,
    quantityTotal: 100,
  });
  return { event, tt };
}

async function invRow(db: Db, ttId: string) {
  const [row] = await db.select().from(ticketInventory).where(eq(ticketInventory.ticketTypeId, ttId));
  return row;
}

test('create event starts in DRAFT with no inventory; publish seeds inventory from capacity (INV-1)', async () => {
  const { db } = await createTestDb();
  const svc = new CatalogService(db);
  const orgId = await makeOrg(db);

  const { event, tt } = await publishableEvent(db, svc, orgId);
  assert.equal(event.status, 'DRAFT');
  assert.equal(await invRow(db, tt.id), undefined, 'no inventory before publish');

  const published = await svc.publishEvent(orgId, event.id);
  assert.equal(published.status, 'PUBLISHED');

  const inv = await invRow(db, tt.id);
  assert.equal(inv.total, 100, 'inventory.total seeded from quantity_total');
  assert.equal(inv.sold, 0);
  assert.equal(inv.held, 0);
});

test('publish is idempotent — re-publishing does not duplicate or reset inventory', async () => {
  const { db } = await createTestDb();
  const svc = new CatalogService(db);
  const orgId = await makeOrg(db);
  const { event, tt } = await publishableEvent(db, svc, orgId);

  await svc.publishEvent(orgId, event.id);
  // Simulate sales, then re-publish (e.g. organizer re-saves) — inventory must be untouched.
  await db.update(ticketInventory).set({ sold: 10 }).where(eq(ticketInventory.ticketTypeId, tt.id));
  await svc.publishEvent(orgId, event.id);

  assert.equal((await invRow(db, tt.id)).sold, 10, 'existing inventory preserved (onConflictDoNothing)');
});

test('a ticket type added to an already-published event is seeded immediately', async () => {
  const { db } = await createTestDb();
  const svc = new CatalogService(db);
  const orgId = await makeOrg(db);
  const { event } = await publishableEvent(db, svc, orgId);
  await svc.publishEvent(orgId, event.id);

  const vip = await svc.createTicketType(orgId, event.id, { name: 'VIP', priceCents: 15000, quantityTotal: 20 });
  assert.equal((await invRow(db, vip.id)).total, 20, 'new tier on a live event gets inventory now');
});

test('publish preconditions: needs an active ticket type, a start time, and a timezone', async () => {
  const { db } = await createTestDb();
  const svc = new CatalogService(db);
  const orgId = await makeOrg(db);

  const bare = await svc.createEvent(orgId, { title: 'TBD', slug: 'tbd' });
  await assert.rejects(() => svc.publishEvent(orgId, bare.id), /at least one active ticket type/i);

  await svc.createTicketType(orgId, bare.id, { name: 'GA', priceCents: 1000, quantityTotal: 5 });
  await assert.rejects(() => svc.publishEvent(orgId, bare.id), /start time/i);

  await svc.updateEvent(orgId, bare.id, { startsAt: '2026-09-01T18:00:00Z' });
  await assert.rejects(() => svc.publishEvent(orgId, bare.id), /timezone/i);

  await svc.updateEvent(orgId, bare.id, { timezone: 'America/New_York' });
  assert.equal((await svc.publishEvent(orgId, bare.id)).status, 'PUBLISHED');
});

test('charges_enabled gate (Phase 5): an un-onboarded org cannot publish', async () => {
  const { db } = await createTestDb();
  const svc = new CatalogService(db);
  // An org with NO cleared Connect account (the default — charges_enabled false).
  const [org] = await db
    .insert(organizations)
    .values({ name: 'NotOnboarded', slug: 'not-onboarded' })
    .returning({ id: organizations.id });
  const { event } = await publishableEvent(db, svc, org.id);

  await assert.rejects(() => svc.publishEvent(org.id, event.id), /org\.charges_not_enabled/);

  // Once Stripe clears the account, the same event publishes.
  await db.update(organizations).set({ chargesEnabled: true }).where(eq(organizations.id, org.id));
  assert.equal((await svc.publishEvent(org.id, event.id)).status, 'PUBLISHED');
});

test('cancelEvent marks CANCELLED, audits (INV-9), and enqueues bulk refunds; idempotent', async () => {
  const { db } = await createTestDb();
  const svc = new CatalogService(db);
  const orgId = await makeOrg(db);
  const [owner] = await db.insert(users).values({ email: 'owner@acme.com', status: 'REGISTERED' }).returning({ id: users.id });
  const { event } = await publishableEvent(db, svc, orgId);
  await svc.publishEvent(orgId, event.id);

  const cancelled = await svc.cancelEvent(orgId, event.id, owner.id);
  assert.equal(cancelled.status, 'CANCELLED');

  const jobs = await db.select().from(outbox).where(eq(outbox.job, 'cancel-event-refunds'));
  assert.equal(jobs.length, 1, 'bulk-refund job enqueued (HR-6)');
  assert.equal((jobs[0].data as { eventId: string }).eventId, event.id);

  const audits = await db.select().from(auditLog).where(eq(auditLog.targetId, event.id));
  assert.equal(audits.length, 1);
  assert.equal(audits[0].action, 'event.cancel');
  assert.equal(audits[0].actorUserId, owner.id);

  // Idempotent — re-cancelling adds no second job or audit.
  await svc.cancelEvent(orgId, event.id, owner.id);
  assert.equal((await db.select().from(outbox).where(eq(outbox.job, 'cancel-event-refunds'))).length, 1);
  assert.equal((await db.select().from(auditLog).where(eq(auditLog.targetId, event.id))).length, 1);
});

test('tenant scoping (INV-3): another org cannot read or mutate this org’s event', async () => {
  const { db } = await createTestDb();
  const svc = new CatalogService(db);
  const orgId = await makeOrg(db, 'org-a');
  const otherOrg = await makeOrg(db, 'org-b');
  const { event } = await publishableEvent(db, svc, orgId);

  await assert.rejects(() => svc.getEventDetail(otherOrg, event.id), /not found/i);
  await assert.rejects(() => svc.updateEvent(otherOrg, event.id, { title: 'Hijack' }), /not found/i);
  await assert.rejects(() => svc.publishEvent(otherOrg, event.id), /not found/i);
  await assert.rejects(
    () => svc.createTicketType(otherOrg, event.id, { name: 'X', priceCents: 0, quantityTotal: 1 }),
    /not found/i,
  );
  // listEvents is naturally scoped — the other org sees none of org-a's events.
  assert.equal((await svc.listEvents(otherOrg)).length, 0);
});

test('server-side validation (INV-5): rejects bad money, capacity, and slug', async () => {
  const { db } = await createTestDb();
  const svc = new CatalogService(db);
  const orgId = await makeOrg(db);
  const event = await svc.createEvent(orgId, { title: 'V', slug: 'v' });

  await assert.rejects(
    () => svc.createTicketType(orgId, event.id, { name: 'GA', priceCents: -1, quantityTotal: 10 }),
    /priceCents/i,
  );
  await assert.rejects(
    () => svc.createTicketType(orgId, event.id, { name: 'GA', priceCents: 1000, quantityTotal: 0 }),
    /quantityTotal/i,
  );
  await assert.rejects(() => svc.createEvent(orgId, { title: 'Bad', slug: 'Bad Slug!' }), /slug/i);
  // priceCents 0 (free/comp tier) is allowed.
  const free = await svc.createTicketType(orgId, event.id, { name: 'Comp', priceCents: 0, quantityTotal: 5 });
  assert.equal(free.priceCents, 0);
});

test('duplicate event slug within an org is rejected (per-org uniqueness)', async () => {
  const { db } = await createTestDb();
  const svc = new CatalogService(db);
  const orgId = await makeOrg(db);
  await svc.createEvent(orgId, { title: 'One', slug: 'show' });
  await assert.rejects(() => svc.createEvent(orgId, { title: 'Two', slug: 'show' }), /already used/i);

  // …but a different org may reuse the same slug.
  const other = await makeOrg(db, 'other');
  assert.ok(await svc.createEvent(other, { title: 'Theirs', slug: 'show' }));
});

test('capacity cannot be lowered below tickets already sold/held (no-oversell)', async () => {
  const { db } = await createTestDb();
  const svc = new CatalogService(db);
  const orgId = await makeOrg(db);
  const { event, tt } = await publishableEvent(db, svc, orgId);
  await svc.publishEvent(orgId, event.id);
  await db.update(ticketInventory).set({ sold: 80 }).where(eq(ticketInventory.ticketTypeId, tt.id));

  await assert.rejects(
    () => svc.updateTicketType(orgId, event.id, tt.id, { quantityTotal: 50 }),
    /below tickets already sold/i,
  );
  // Raising capacity is fine and flows to the live inventory row.
  await svc.updateTicketType(orgId, event.id, tt.id, { quantityTotal: 150 });
  assert.equal((await invRow(db, tt.id)).total, 150);
});
