import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../../db/test-db';
import { organizations } from '../../db/schema/identity';
import { ticketInventory } from '../../db/schema/ordering';
import { CatalogService } from '../catalog/catalog.service';
import { DiscoveryService } from './discovery.service';

type Db = Awaited<ReturnType<typeof createTestDb>>['db'];

async function makeOrg(db: Db, name: string, slug: string) {
  // Cleared Connect account so events can be published (Phase 5 charges_enabled gate).
  const [org] = await db
    .insert(organizations)
    .values({ name, slug, stripeAccountId: `acct_${slug}`, chargesEnabled: true })
    .returning({ id: organizations.id });
  return org.id;
}

// A published event with a GA tier (5000) and a VIP tier (15000), each cap 100.
async function publishEvent(catalog: CatalogService, orgId: string, slug: string) {
  const event = await catalog.createEvent(orgId, {
    title: 'Fest',
    slug,
    startsAt: '2026-08-01T19:00:00Z',
    timezone: 'America/Los_Angeles',
  });
  const ga = await catalog.createTicketType(orgId, event.id, { name: 'GA', priceCents: 5000, quantityTotal: 100, sortOrder: 0 });
  const vip = await catalog.createTicketType(orgId, event.id, { name: 'VIP', priceCents: 15000, quantityTotal: 100, sortOrder: 1 });
  await catalog.publishEvent(orgId, event.id);
  return { event, ga, vip };
}

test('listing returns only PUBLISHED events with org + "from" price', async () => {
  const { db } = await createTestDb();
  const catalog = new CatalogService(db);
  const discovery = new DiscoveryService(db, catalog);
  const orgId = await makeOrg(db, 'Acme', 'acme');

  await publishEvent(catalog, orgId, 'live-show');
  // A draft event must NOT appear.
  await catalog.createEvent(orgId, { title: 'Hidden', slug: 'draft-show' });

  const cards = await discovery.listEvents({});
  assert.equal(cards.length, 1, 'only the published event is listed');
  assert.equal(cards[0].slug, 'live-show');
  assert.equal(cards[0].organization.slug, 'acme');
  assert.equal(cards[0].priceFromCents, 5000, 'cheapest active tier');
});

test('event page returns full detail with live per-tier availability', async () => {
  const { db } = await createTestDb();
  const catalog = new CatalogService(db);
  const discovery = new DiscoveryService(db, catalog);
  const orgId = await makeOrg(db, 'Acme', 'acme');
  const { ga, vip } = await publishEvent(catalog, orgId, 'live-show');

  // Sell out GA; hold a few VIP.
  await db.update(ticketInventory).set({ sold: 100 }).where(eq(ticketInventory.ticketTypeId, ga.id));
  await db.update(ticketInventory).set({ held: 10 }).where(eq(ticketInventory.ticketTypeId, vip.id));

  const page = await discovery.getEventPage('acme', 'live-show');
  assert.equal(page.organization.name, 'Acme');
  assert.equal(page.ticketTypes.length, 2);

  const gaCard = page.ticketTypes.find((t) => t.id === ga.id)!;
  assert.equal(gaCard.available, 0);
  assert.equal(gaCard.soldOut, true);

  const vipCard = page.ticketTypes.find((t) => t.id === vip.id)!;
  assert.equal(vipCard.available, 90, 'total 100 − 10 held');
  assert.equal(vipCard.soldOut, false);
  // Sorted by sortOrder: GA (0) before VIP (1).
  assert.deepEqual(page.ticketTypes.map((t) => t.name), ['GA', 'VIP']);
});

test('a DRAFT (or unknown) event is 404 — existence is not leaked', async () => {
  const { db } = await createTestDb();
  const catalog = new CatalogService(db);
  const discovery = new DiscoveryService(db, catalog);
  const orgId = await makeOrg(db, 'Acme', 'acme');
  await catalog.createEvent(orgId, { title: 'Secret', slug: 'unpublished' });

  await assert.rejects(() => discovery.getEventPage('acme', 'unpublished'), /not found/i);
  await assert.rejects(() => discovery.getEventPage('acme', 'does-not-exist'), /not found/i);
  await assert.rejects(() => discovery.getEventPage('no-such-org', 'live-show'), /not found/i);
});

test('hidden ticket types are not exposed on the public page', async () => {
  const { db } = await createTestDb();
  const catalog = new CatalogService(db);
  const discovery = new DiscoveryService(db, catalog);
  const orgId = await makeOrg(db, 'Acme', 'acme');
  const { event, vip } = await publishEvent(catalog, orgId, 'live-show');

  await catalog.updateTicketType(orgId, event.id, vip.id, { status: 'HIDDEN' });
  const page = await discovery.getEventPage('acme', 'live-show');
  assert.deepEqual(page.ticketTypes.map((t) => t.name), ['GA'], 'hidden VIP tier is omitted');
});

test('listing surfaces venue + category and the category facet filters', async () => {
  const { db } = await createTestDb();
  const catalog = new CatalogService(db);
  const discovery = new DiscoveryService(db, catalog);
  const orgId = await makeOrg(db, 'Acme', 'acme');
  const venue = await catalog.createVenue(orgId, { name: 'The Fillmore', city: 'San Francisco', region: 'CA' });

  const music = await catalog.createEvent(orgId, {
    title: 'Neon Dusk', slug: 'neon-dusk', category: 'music', venueId: venue.id,
    startsAt: '2026-06-21T21:00:00Z', timezone: 'America/Los_Angeles',
  });
  await catalog.createTicketType(orgId, music.id, { name: 'GA', priceCents: 4500, quantityTotal: 50 });
  await catalog.publishEvent(orgId, music.id);

  const comedy = await catalog.createEvent(orgId, {
    title: 'Laughs', slug: 'laughs', category: 'comedy',
    startsAt: '2026-06-22T20:00:00Z', timezone: 'America/Los_Angeles',
  });
  await catalog.createTicketType(orgId, comedy.id, { name: 'GA', priceCents: 2800, quantityTotal: 50 });
  await catalog.publishEvent(orgId, comedy.id);

  const all = await discovery.listEvents({});
  assert.equal(all.length, 2);
  const musicCard = all.find((c) => c.slug === 'neon-dusk')!;
  assert.equal(musicCard.category, 'music');
  assert.equal(musicCard.venue?.name, 'The Fillmore');
  assert.equal(musicCard.venue?.city, 'San Francisco');
  assert.equal(all.find((c) => c.slug === 'laughs')!.venue, null, 'no venue ⇒ null');

  const onlyMusic = await discovery.listEvents({ category: 'music' });
  assert.deepEqual(onlyMusic.map((c) => c.slug), ['neon-dusk'], 'category facet narrows the listing');
});

test('event page includes venue + subtitle + ageRestriction + doorsAt', async () => {
  const { db } = await createTestDb();
  const catalog = new CatalogService(db);
  const discovery = new DiscoveryService(db, catalog);
  const orgId = await makeOrg(db, 'Acme', 'acme');
  const venue = await catalog.createVenue(orgId, { name: 'EBC at Night', city: 'Las Vegas', region: 'NV' });
  const ev = await catalog.createEvent(orgId, {
    title: 'Two Friends', slug: 'two-friends', subtitle: 'late night', ageRestriction: 'AGES_21_PLUS',
    venueId: venue.id, doorsAt: '2026-08-30T21:30:00Z', startsAt: '2026-08-30T22:30:00Z',
    timezone: 'America/Los_Angeles',
    refundPolicy: 'All sales final.',
    infoSections: [{ heading: 'Parking', body: 'Lot opens at 9pm.' }],
  });
  await catalog.createTicketType(orgId, ev.id, { name: 'GA', priceCents: 6000, quantityTotal: 100 });
  await catalog.publishEvent(orgId, ev.id);

  const page = await discovery.getEventPage('acme', 'two-friends');
  assert.equal(page.subtitle, 'late night');
  assert.equal(page.ageRestriction, 'AGES_21_PLUS');
  assert.ok(page.doorsAt instanceof Date);
  assert.equal(page.venue?.name, 'EBC at Night');
  assert.equal(page.venue?.region, 'NV');
  assert.equal(page.refundPolicy, 'All sales final.');
  assert.deepEqual(page.infoSections, [{ heading: 'Parking', body: 'Lot opens at 9pm.' }]);
});

test('pagination caps the page size and offsets', async () => {
  const { db } = await createTestDb();
  const catalog = new CatalogService(db);
  const discovery = new DiscoveryService(db, catalog);
  const orgId = await makeOrg(db, 'Acme', 'acme');
  for (let i = 0; i < 3; i++) await publishEvent(catalog, orgId, `show-${i}`);

  assert.equal((await discovery.listEvents({ limit: 2 })).length, 2);
  assert.equal((await discovery.listEvents({ limit: 2, offset: 2 })).length, 1);
});
