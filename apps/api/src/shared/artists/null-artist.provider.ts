import type { ArtistProvider } from './artist-provider';

// Used when Spotify isn't configured. Search is unavailable; the lineup falls back to manual entry
// (name + paste an artist link) — the embed still works from a pasted spotifyArtistId.
export class NullArtistProvider implements ArtistProvider {
  isConfigured() {
    return false;
  }
  async searchArtists() {
    return [];
  }
  async getArtist() {
    return null;
  }
}
