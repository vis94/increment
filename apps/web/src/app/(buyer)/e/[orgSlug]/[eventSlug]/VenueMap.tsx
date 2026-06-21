import type { Venue } from '@/lib/types';

// Venue block for the public event page — a Google Map of the venue + address + a Directions
// deep-link. The map uses the Google Maps Embed API (a plain iframe, no JS SDK), gated on the same
// NEXT_PUBLIC_GOOGLE_MAPS_API_KEY used by venue autocomplete (the key must also have the *Maps
// Embed API* enabled). Unset key ⇒ a hatch placeholder; Directions still works (it's a normal
// google.com/maps URL, no key needed).
const KEY = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;

function addressLine(v: Venue): string {
  return [v.address1, v.address2, v.city, v.region, v.postalCode].filter(Boolean).join(', ');
}

export function VenueMap({ venue }: { venue: Venue }) {
  const address = addressLine(venue);
  const hasCoords = venue.latitude != null && venue.longitude != null;

  // Embed query — prefer a place id (most precise), then coordinates, then the text address.
  const q = venue.googlePlaceId
    ? `place_id:${venue.googlePlaceId}`
    : hasCoords
      ? `${venue.latitude},${venue.longitude}`
      : address || venue.name;
  const embedSrc = KEY
    ? `https://www.google.com/maps/embed/v1/place?key=${KEY}&q=${encodeURIComponent(q)}&zoom=15`
    : null;

  // Directions deep-link works without an API key.
  const destination = hasCoords ? `${venue.latitude},${venue.longitude}` : address || venue.name;
  const directionsUrl =
    `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destination)}` +
    (venue.googlePlaceId ? `&destination_place_id=${venue.googlePlaceId}` : '');

  return (
    <div className="overflow-hidden rounded-2xl border border-border">
      {embedSrc ? (
        <iframe
          title={`Map of ${venue.name}`}
          src={embedSrc}
          className="block aspect-[21/9] w-full"
          style={{ border: 0 }}
          loading="lazy"
          referrerPolicy="no-referrer-when-downgrade"
          allowFullScreen
        />
      ) : (
        <div className="flex aspect-[21/9] items-center justify-center poster-hatch">
          <span className="font-mono text-xs uppercase tracking-[0.1em] text-muted-foreground">
            venue map
          </span>
        </div>
      )}
      <div className="flex items-center justify-between gap-4 px-6 py-5">
        <div className="min-w-0">
          <div className="text-lg font-bold text-foreground">{venue.name}</div>
          {address && <div className="mt-0.5 text-sm text-muted-foreground">{address}</div>}
        </div>
        <a
          href={directionsUrl}
          target="_blank"
          rel="noreferrer"
          className="shrink-0 rounded-full border border-border bg-card px-5 py-2.5 text-sm font-semibold text-foreground no-underline transition-colors hover:bg-secondary"
        >
          Directions
        </a>
      </div>
    </div>
  );
}
