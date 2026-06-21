import { Badge } from '@/components/ui/badge';
import type { EventPagePerformer } from '@/lib/types';

// Event lineup for the public event page. Each performer with a linked Spotify artist gets an
// embedded Spotify player (the artist embed surfaces their top tracks — one tap to preview), which
// is the whole point: buyers hear the act before buying. Acts with no Spotify show as a name card
// (comedy/speakers/sports). Headliners are ordered first by the API and flagged here.
export function EventLineup({ performers }: { performers: EventPagePerformer[] }) {
  if (!performers || performers.length === 0) return null;

  return (
    <section>
      <h2 className="mb-3 text-xl font-extrabold tracking-[-0.02em]">Lineup</h2>
      <div className="grid gap-4 sm:grid-cols-2">
        {performers.map((p) =>
          p.spotifyArtistId ? (
            <div key={p.id} className="relative overflow-hidden rounded-xl">
              {p.headliner && (
                <span className="absolute right-2 top-2 z-10 rounded-full bg-accent px-2.5 py-0.5 text-[11px] font-semibold text-accent-foreground shadow-sm">
                  Headliner
                </span>
              )}
              <iframe
                title={p.name}
                src={`https://open.spotify.com/embed/artist/${p.spotifyArtistId}?utm_source=increment`}
                width="100%"
                height={152}
                loading="lazy"
                allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
                style={{ border: 0, borderRadius: 12 }}
              />
            </div>
          ) : (
            <div
              key={p.id}
              className="flex items-center justify-between gap-2 rounded-xl border border-border bg-secondary/40 px-4 py-5"
            >
              <span className="font-semibold">{p.name}</span>
              {p.headliner && <Badge variant="accent">Headliner</Badge>}
            </div>
          ),
        )}
      </div>
    </section>
  );
}
