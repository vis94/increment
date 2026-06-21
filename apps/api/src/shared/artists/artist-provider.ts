// Swappable seam for artist metadata (Spotify now; another music DB later). Server-side only — the
// secret never reaches the client. Env-gated: when Spotify isn't configured the NullArtistProvider
// is used and the lineup falls back to manual entry / embed-only (still fully functional).
export interface ArtistResult {
  spotifyArtistId: string;
  name: string;
  imageUrl: string | null; // hotlinked Spotify CDN url (never re-hosted, per their Developer Policy)
  genres: string[];
  spotifyUrl: string;
  followers: number | null;
}

export interface ArtistProvider {
  // Whether artist search is available (creds present). The UI hides search + shows manual entry
  // when false; the API search endpoint returns [] rather than erroring.
  isConfigured(): boolean;
  searchArtists(query: string, limit?: number): Promise<ArtistResult[]>;
  // Canonical artist by Spotify id — used to enrich a performer on add (image/genres/url).
  getArtist(spotifyArtistId: string): Promise<ArtistResult | null>;
}

export const ARTIST_PROVIDER = Symbol('ARTIST_PROVIDER');
