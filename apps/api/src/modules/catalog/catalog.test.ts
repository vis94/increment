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

test('venues: create/list/update are org-scoped (INV-3)', async () => {
  const { db } = await createTestDb();
  const svc = new CatalogService(db);
  const orgId = await makeOrg(db, 'org-a');
  const otherOrg = await makeOrg(db, 'org-b');

  const v = await svc.createVenue(orgId, {
    name: 'The Fillmore',
    city: 'San Francisco',
    region: 'CA',
    country: 'us', // normalized to uppercase
    latitude: 37.78,
    longitude: -122.43,
  });
  assert.equal(v.country, 'US');
  assert.equal(v.city, 'San Francisco');

  assert.equal((await svc.listVenues(orgId)).length, 1);
  assert.equal((await svc.listVenues(otherOrg)).length, 0, 'other org sees none');

  const updated = await svc.updateVenue(orgId, v.id, { name: 'The Fillmore SF' });
  assert.equal(updated.name, 'The Fillmore SF');

  // Another org cannot update this venue.
  await assert.rejects(() => svc.updateVenue(otherOrg, v.id, { name: 'Hijack' }), /not found/i);
  // Bad coordinate / country are rejected.
  await assert.rejects(() => svc.createVenue(orgId, { name: 'X', latitude: 200 }), /latitude/i);
  await assert.rejects(() => svc.createVenue(orgId, { name: 'X', country: 'USA' }), /country/i);
});

test('event accepts Tier-1 fields (venue/category/age/doors/subtitle) and validates them', async () => {
  const { db } = await createTestDb();
  const svc = new CatalogService(db);
  const orgId = await makeOrg(db);
  const venue = await svc.createVenue(orgId, { name: 'The Fillmore', city: 'San Francisco', region: 'CA' });

  const ev = await svc.createEvent(orgId, {
    title: 'Neon Dusk',
    slug: 'neon-dusk',
    subtitle: 'one night only',
    category: 'Music', // normalized to lowercase
    ageRestriction: 'ages_18_plus', // normalized to upper enum
    venueId: venue.id,
    doorsAt: '2026-06-21T20:00:00Z',
    startsAt: '2026-06-21T21:00:00Z',
    timezone: 'America/Los_Angeles',
  });
  assert.equal(ev.subtitle, 'one night only');
  assert.equal(ev.category, 'music');
  assert.equal(ev.ageRestriction, 'AGES_18_PLUS');
  assert.equal(ev.venueId, venue.id);
  assert.ok(ev.doorsAt instanceof Date);

  // Validation: unknown category / age rejected.
  await assert.rejects(() => svc.createEvent(orgId, { title: 'B', slug: 'b1', category: 'bogus' }), /category/i);
  await assert.rejects(() => svc.createEvent(orgId, { title: 'C', slug: 'c1', ageRestriction: 'AGES_99' }), /ageRestriction/i);

  // A venue from another org cannot be attached (INV-3).
  const other = await makeOrg(db, 'org-other');
  await assert.rejects(() => svc.createEvent(other, { title: 'D', slug: 'd1', venueId: venue.id }), /venueId/i);

  // Clearing the venue on update (null) is allowed.
  const cleared = await svc.updateEvent(orgId, ev.id, { venueId: null });
  assert.equal(cleared.venueId, null);
});

test('event refundPolicy + infoSections are sanitized, bounded, and default to []', async () => {
  const { db } = await createTestDb();
  const svc = new CatalogService(db);
  const orgId = await makeOrg(db);

  const ev = await svc.createEvent(orgId, {
    title: 'Fest',
    slug: 'fest',
    refundPolicy: '  All sales final.  ',
    infoSections: [
      { heading: ' Parking ', body: ' Lot opens at 5pm. ' },
      { heading: '', body: '' }, // fully-blank row is dropped
    ],
  });
  assert.equal(ev.refundPolicy, 'All sales final.', 'trimmed');
  assert.deepEqual(ev.infoSections, [{ heading: 'Parking', body: 'Lot opens at 5pm.' }]);

  // Not provided ⇒ stored as [] (column default).
  const bare = await svc.createEvent(orgId, { title: 'Bare', slug: 'bare' });
  assert.deepEqual(bare.infoSections, []);

  // Bounded count.
  const many = Array.from({ length: 31 }, (_, i) => ({ heading: `H${i}`, body: 'x' }));
  await assert.rejects(() => svc.createEvent(orgId, { title: 'X', slug: 'x9', infoSections: many }), /30 entries/i);

  // Update replaces the whole array.
  const updated = await svc.updateEvent(orgId, ev.id, { infoSections: [{ heading: 'FAQ', body: 'Q&A' }] });
  assert.deepEqual(updated.infoSections, [{ heading: 'FAQ', body: 'Q&A' }]);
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
