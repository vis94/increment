import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from '../../db/test-db';
import { organizations } from '../../db/schema/identity';
import { events } from '../../db/schema/catalog';
import { CatalogService, parseSpotifyArtistId } from './catalog.service';
import type { ArtistProvider } from '../../shared/artists/artist-provider';

type Db = Awaited<ReturnType<typeof createTestDb>>['db'];

// A configured ArtistProvider stub (stands in for Spotify) to exercise the full-API enrichment path.
const fakeArtists: ArtistProvider = {
  isConfigured: () => true,
  searchArtists: async (q) => [
    { spotifyArtistId: 'srch1', name: `Match: ${q}`, imageUrl: 'https://i.scdn.co/s', genres: ['pop'], spotifyUrl: 'https://open.spotify.com/artist/srch1', followers: 10 },
  ],
  getArtist: async (id) => ({
    spotifyArtistId: id,
    name: 'Daft Punk',
    imageUrl: 'https://i.scdn.co/image',
    genres: ['french house', 'electro'],
    spotifyUrl: `https://open.spotify.com/artist/${id}`,
    followers: 9999,
  }),
};

async function seed(db: Db) {
  const [org] = await db.insert(organizations).values({ name: 'Acme', slug: 'acme' }).returning({ id: organizations.id });
  const [other] = await db.insert(organizations).values({ name: 'Other', slug: 'other' }).returning({ id: organizations.id });
  const [event] = await db
    .insert(events)
    .values({ organizationId: org.id, title: 'Fest', slug: 'fest', currency: 'USD', status: 'PUBLISHED' })
    .returning({ id: events.id });
  return { orgId: org.id, otherOrgId: other.id, eventId: event.id };
}

test('parseSpotifyArtistId accepts links, URIs, and raw ids; rejects junk', () => {
  const ID = '4q3ewBCX7sLwd24euuV69X';
  assert.equal(parseSpotifyArtistId(`https://open.spotify.com/artist/${ID}`), ID);
  assert.equal(parseSpotifyArtistId(`https://open.spotify.com/artist/${ID}?si=abc`), ID);
  assert.equal(parseSpotifyArtistId(`https://open.spotify.com/intl-de/artist/${ID}`), ID);
  assert.equal(parseSpotifyArtistId(`spotify:artist:${ID}`), ID);
  assert.equal(parseSpotifyArtistId(ID), ID);
  assert.equal(parseSpotifyArtistId('https://open.spotify.com/track/123'), null);
  assert.equal(parseSpotifyArtistId('just a name'), null);
  assert.equal(parseSpotifyArtistId(''), null);
  assert.equal(parseSpotifyArtistId(null), null);
});

test('addPerformer parses Spotify id, orders headliners first, and is tenant-scoped (INV-3)', async () => {
  const { db } = await createTestDb();
  const ctx = await seed(db);
  const catalog = new CatalogService(db);

  await catalog.addPerformer(ctx.orgId, ctx.eventId, {
    name: 'Opener',
    spotify: 'https://open.spotify.com/artist/1uNFoZAHBGtllmzznpCI3s',
    sortOrder: 1,
  });
  await catalog.addPerformer(ctx.orgId, ctx.eventId, {
    name: 'Headliner',
    spotify: 'spotify:artist:0TnOYISbd1XYRBk9myaseg',
    headliner: true,
    sortOrder: 0,
  });
  await catalog.addPerformer(ctx.orgId, ctx.eventId, { name: 'Comedian (no spotify)', sortOrder: 2 });

  const list = await catalog.getPerformers(ctx.eventId);
  assert.equal(list.length, 3);
  assert.equal(list[0].name, 'Headliner'); // headliners first
  assert.equal(list[0].spotifyArtistId, '0TnOYISbd1XYRBk9myaseg');
  assert.equal(list[2].spotifyArtistId, null); // name-only act

  // Another org cannot add a performer to this event (404 — not its event).
  await assert.rejects(() => catalog.addPerformer(ctx.otherOrgId, ctx.eventId, { name: 'X' }));
});

test('full-API mode enriches a performer (name/image/genres) from the ArtistProvider', async () => {
  const { db } = await createTestDb();
  const ctx = await seed(db);
  const catalog = new CatalogService(db, fakeArtists);

  // Add with only a Spotify link (no name) — the API fills the name + image + genres.
  const p = await catalog.addPerformer(ctx.orgId, ctx.eventId, {
    spotify: 'https://open.spotify.com/artist/0TnOYISbd1XYRBk9myaseg',
  });
  assert.equal(p.name, 'Daft Punk');
  assert.equal(p.spotifyArtistId, '0TnOYISbd1XYRBk9myaseg');
  assert.equal(p.imageUrl, 'https://i.scdn.co/image');
  assert.deepEqual(p.genres, ['french house', 'electro']);
  assert.equal(p.spotifyUrl, 'https://open.spotify.com/artist/0TnOYISbd1XYRBk9myaseg');

  assert.equal(catalog.artistsConfigured(), true);
  assert.equal((await catalog.searchArtists('daft')).length, 1);
});

test('no-API mode: search is empty, manual add still works (name required)', async () => {
  const { db } = await createTestDb();
  const ctx = await seed(db);
  const catalog = new CatalogService(db); // default null provider

  assert.equal(catalog.artistsConfigured(), false);
  assert.deepEqual(await catalog.searchArtists('x'), []);
  await assert.rejects(() => catalog.addPerformer(ctx.orgId, ctx.eventId, { spotify: null })); // no name
  const p = await catalog.addPerformer(ctx.orgId, ctx.eventId, { name: 'Local Act' });
  assert.equal(p.name, 'Local Act');
  assert.equal(p.imageUrl, null);
});

test('getEventDetail includes performers; removePerformer deletes', async () => {
  const { db } = await createTestDb();
  const ctx = await seed(db);
  const catalog = new CatalogService(db);
  const p = await catalog.addPerformer(ctx.orgId, ctx.eventId, { name: 'Act' });

  const detail = await catalog.getEventDetail(ctx.orgId, ctx.eventId);
  assert.equal(detail.performers.length, 1);
  assert.equal(detail.performers[0].name, 'Act');

  await catalog.removePerformer(ctx.orgId, ctx.eventId, p.id);
  assert.deepEqual(await catalog.getPerformers(ctx.eventId), []);
});
