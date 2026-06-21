import type { ArtistProvider, ArtistResult } from './artist-provider';

// Spotify Web API adapter (server-side, client-credentials flow — public catalog data, no user
// login). Caches the bearer token until shortly before expiry. Uses native fetch (Node 20+). On any
// API error it returns empty/null rather than throwing, so a Spotify hiccup never breaks lineup
// editing (the organizer can still add manually).
interface SpotifyArtist {
  id: string;
  name: string;
  genres?: string[];
  images?: { url: string; width: number; height: number }[];
  external_urls?: { spotify?: string };
  followers?: { total?: number };
}

export class SpotifyArtistProvider implements ArtistProvider {
  private readonly id = process.env.SPOTIFY_CLIENT_ID!;
  private readonly secret = process.env.SPOTIFY_CLIENT_SECRET!;
  private token: { value: string; expiresAt: number } | null = null;

  isConfigured(): boolean {
    return Boolean(this.id && this.secret);
  }

  private async accessToken(): Promise<string | null> {
    if (this.token && this.token.expiresAt > Date.now() + 30_000) return this.token.value;
    try {
      const res = await fetch('https://accounts.spotify.com/api/token', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${this.id}:${this.secret}`).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: 'grant_type=client_credentials',
      });
      if (!res.ok) return null;
      const json = (await res.json()) as { access_token: string; expires_in: number };
      this.token = { value: json.access_token, expiresAt: Date.now() + json.expires_in * 1000 };
      return this.token.value;
    } catch {
      return null;
    }
  }

  private toResult(a: SpotifyArtist): ArtistResult {
    // Prefer a ~300px image (index 1 is usually 320px) for cards; fall back to the first.
    const img = a.images?.[1]?.url ?? a.images?.[0]?.url ?? null;
    return {
      spotifyArtistId: a.id,
      name: a.name,
      imageUrl: img,
      genres: a.genres ?? [],
      spotifyUrl: a.external_urls?.spotify ?? `https://open.spotify.com/artist/${a.id}`,
      followers: a.followers?.total ?? null,
    };
  }

  async searchArtists(query: string, limit = 8): Promise<ArtistResult[]> {
    const q = query?.trim();
    if (!q) return [];
    const token = await this.accessToken();
    if (!token) return [];
    try {
      const url = `https://api.spotify.com/v1/search?type=artist&limit=${Math.min(limit, 20)}&q=${encodeURIComponent(q)}`;
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) return [];
      const json = (await res.json()) as { artists?: { items?: SpotifyArtist[] } };
      return (json.artists?.items ?? []).map((a) => this.toResult(a));
    } catch {
      return [];
    }
  }

  async getArtist(spotifyArtistId: string): Promise<ArtistResult | null> {
    if (!spotifyArtistId) return null;
    const token = await this.accessToken();
    if (!token) return null;
    try {
      const res = await fetch(`https://api.spotify.com/v1/artists/${spotifyArtistId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return null;
      return this.toResult((await res.json()) as SpotifyArtist);
    } catch {
      return null;
    }
  }
}
