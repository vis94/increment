import type { EventPagePerformer } from '@/lib/types';

// Event lineup for the public event page — a horizontal rail of artist cards (matching the Studio
// design). Each act with a linked Spotify artist shows their Spotify photo; the whole card links out
// to the artist's Spotify page. Acts without Spotify (comedy/speakers/sports) show a name card.
// Headliners are ordered first by the API and flagged here.
export function EventLineup({ performers }: { performers: EventPagePerformer[] }) {
  if (!performers || performers.length === 0) return null;

  return (
    <section>
      <h2 className="mb-[18px] text-2xl font-extrabold tracking-[-0.02em]">Lineup</h2>
      <div className="flex gap-[18px] overflow-x-auto pb-3 [scroll-snap-type:x_proximity]">
        {performers.map((p) => {
          const role = p.genres.slice(0, 2).join(' · ') || (p.headliner ? 'Headliner' : 'Performer');
          const photo = (
            <div className="relative h-[212px] w-[172px] overflow-hidden rounded-2xl poster-hatch">
              {p.imageUrl ? (
                // eslint-disable-next-line @next/next/no-img-element -- Spotify CDN URL, arbitrary host
                <img
                  src={p.imageUrl}
                  alt={p.name}
                  className="absolute inset-0 h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
                />
              ) : (
                <div className="absolute inset-0 flex items-center justify-center">
                  <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground">
                    artist photo
                  </span>
                </div>
              )}
              {p.headliner && (
                <span className="absolute left-2.5 top-2.5 rounded-md bg-accent px-2 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.04em] text-accent-foreground">
                  Headliner
                </span>
              )}
              {p.spotifyUrl && (
                <span className="absolute bottom-2.5 right-2.5 rounded-full bg-background/85 px-2.5 py-1 text-[11px] font-semibold text-foreground opacity-0 backdrop-blur-sm transition-opacity group-hover:opacity-100">
                  Spotify ↗
                </span>
              )}
            </div>
          );
          const meta = (
            <div className="pt-[13px]">
              <div className="text-[17px] font-bold leading-[1.15] tracking-[-0.01em] text-foreground">
                {p.name}
              </div>
              <div className="mt-1 font-mono text-[11px] capitalize tracking-[0.04em] text-muted-foreground">
                {role}
              </div>
            </div>
          );

          return p.spotifyUrl ? (
            <a
              key={p.id}
              href={p.spotifyUrl}
              target="_blank"
              rel="noreferrer"
              title={`${p.name} on Spotify`}
              className="group block w-[172px] flex-none no-underline [scroll-snap-align:start]"
            >
              {photo}
              {meta}
            </a>
          ) : (
            <div key={p.id} className="group w-[172px] flex-none [scroll-snap-align:start]">
              {photo}
              {meta}
            </div>
          );
        })}
      </div>
    </section>
  );
}
