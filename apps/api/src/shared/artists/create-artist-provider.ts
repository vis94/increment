import { NullArtistProvider } from './null-artist.provider';
import type { ArtistProvider } from './artist-provider';

// Env-gated factory (same pattern as Storage/Mail/Settlement). Spotify creds present ⇒ the Spotify
// adapter; otherwise the null provider (manual-only lineup). Lazy-require so the Spotify module
// loads only when configured.
export function createArtistProvider(): ArtistProvider {
  if (process.env.SPOTIFY_CLIENT_ID && process.env.SPOTIFY_CLIENT_SECRET) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { SpotifyArtistProvider } = require('./spotify-artist.provider') as typeof import('./spotify-artist.provider');
    return new SpotifyArtistProvider();
  }
  return new NullArtistProvider();
}
