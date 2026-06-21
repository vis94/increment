import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createArtistProvider } from './create-artist-provider';
import type { ArtistProvider } from './artist-provider';

// Integration test against the LIVE Spotify Web API (client-credentials flow). This is the only test
// that makes real network calls — every other artist test uses a stub (see performers.test.ts). It is
// SKIPPED unless SPOTIFY_CLIENT_ID/SECRET are present, so CI without the secrets stays green. To run
// it, put the creds in apps/api/.env (or export them) and:
//   node --import tsx --test src/shared/artists/spotify-artist.provider.integration.test.ts
const configured = Boolean(process.env.SPOTIFY_CLIENT_ID && process.env.SPOTIFY_CLIENT_SECRET);
const skip = configured
  ? false
  : 'set SPOTIFY_CLIENT_ID/SECRET to run the live Spotify integration test';

// A well-known, stable artist gives deterministic assertions (this id is unlikely to change).
const DAFT_PUNK_ID = '4tZwfgrHOc3mvqYlEYSvVi';

test('createArtistProvider yields a configured Spotify provider when creds are set', { skip }, () => {
  const provider = createArtistProvider();
  assert.equal(provider.isConfigured(), true);
});

test('live Spotify search returns matching artists with full metadata', { skip }, async () => {
  const provider: ArtistProvider = createArtistProvider();
  const results = await provider.searchArtists('Daft Punk', 5);
  assert.ok(results.length > 0, 'expected at least one search result');

  const daft = results.find((r) => r.name.toLowerCase() === 'daft punk');
  assert.ok(daft, 'expected Daft Punk among the results');
  assert.match(daft!.spotifyArtistId, /^[A-Za-z0-9]{22}$/);
  assert.ok(
    daft!.spotifyUrl.startsWith('https://open.spotify.com/artist/'),
    'spotifyUrl should be a canonical artist link',
  );
  assert.ok(Array.isArray(daft!.genres));
});

test('live Spotify getArtist resolves a known id to its metadata', { skip }, async () => {
  const provider = createArtistProvider();
  const artist = await provider.getArtist(DAFT_PUNK_ID);
  assert.ok(artist, 'expected an artist for the Daft Punk id');
  assert.equal(artist!.spotifyArtistId, DAFT_PUNK_ID);
  assert.equal(artist!.name, 'Daft Punk');
  assert.ok(Array.isArray(artist!.genres));
});

test('live Spotify getArtist returns null for a non-existent id (graceful 404)', { skip }, async () => {
  const provider = createArtistProvider();
  // Valid base62 shape, but no such artist — the provider swallows the 404 and returns null.
  const artist = await provider.getArtist('0000000000000000000000');
  assert.equal(artist, null);
});
