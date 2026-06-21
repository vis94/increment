'use client';

import { useEffect, useRef, useState } from 'react';

// Google Places autocomplete (new Places API) → returns clean, validated, structured venue data.
// Key is a browser key (NEXT_PUBLIC_*) secured by HTTP-referrer restriction (Google's intended
// model). When the key is unset, `placesEnabled` is false and callers fall back to manual entry.
// Google's JS objects are loosely typed here (the new Places API types are still settling), so we
// use `any` rather than pull in @types/google.maps.

const KEY = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;
export const placesEnabled = Boolean(KEY);

export interface PlaceResult {
  name: string;
  address1: string | null;
  city: string | null;
  region: string | null; // state/province (short, e.g. CA)
  postalCode: string | null;
  country: string; // ISO-3166 alpha-2
  latitude: number | null;
  longitude: number | null;
  googlePlaceId: string;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
let mapsPromise: Promise<any> | null = null;
function loadMaps(): Promise<any> {
  if (mapsPromise) return mapsPromise;
  mapsPromise = new Promise((resolve, reject) => {
    const w = window as any;
    if (w.google?.maps) return resolve(w.google.maps);
    const s = document.createElement('script');
    s.src = `https://maps.googleapis.com/maps/api/js?key=${KEY}&libraries=places&v=weekly&loading=async`;
    s.async = true;
    s.onload = () => resolve((window as any).google.maps);
    s.onerror = () => reject(new Error('Failed to load Google Maps'));
    document.head.appendChild(s);
  });
  return mapsPromise;
}

export function PlaceAutocomplete({
  onSelect,
  placeholder = 'Search a venue or address…',
}: {
  onSelect: (place: PlaceResult) => void;
  placeholder?: string;
}) {
  const [input, setInput] = useState('');
  const [suggestions, setSuggestions] = useState<any[]>([]);
  const [open, setOpen] = useState(false);
  const placesRef = useRef<any>(null);
  const tokenRef = useRef<any>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!KEY) return;
    loadMaps()
      .then(async (maps) => {
        placesRef.current = await maps.importLibrary('places');
      })
      .catch((e) => console.warn('[venue search] Google Maps failed to load:', e));
  }, []);

  useEffect(() => {
    function onDocClick(e: MouseEvent) {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  useEffect(() => {
    const places = placesRef.current;
    if (!input.trim() || !places) {
      setSuggestions([]);
      return;
    }
    const handle = setTimeout(async () => {
      try {
        const { AutocompleteSuggestion, AutocompleteSessionToken } = places;
        if (!tokenRef.current) tokenRef.current = new AutocompleteSessionToken();
        const res = await AutocompleteSuggestion.fetchAutocompleteSuggestions({
          input,
          sessionToken: tokenRef.current,
        });
        setSuggestions(res.suggestions ?? []);
        setOpen(true);
      } catch (e) {
        // Surfaced so a misconfigured key (Places API New not enabled / referrer or API
        // restriction) is debuggable — the Maps lib otherwise fails this call silently.
        console.warn('[venue search] Places autocomplete request failed:', e);
        setSuggestions([]);
      }
    }, 220);
    return () => clearTimeout(handle);
  }, [input]);

  async function pick(suggestion: any) {
    try {
      const place = suggestion.placePrediction.toPlace();
      await place.fetchFields({
        fields: ['id', 'displayName', 'formattedAddress', 'addressComponents', 'location'],
      });
      const comp = (type: string) =>
        place.addressComponents?.find((c: any) => c.types?.includes(type));
      const result: PlaceResult = {
        name: place.displayName ?? input,
        address1:
          [comp('street_number')?.longText, comp('route')?.longText].filter(Boolean).join(' ') ||
          null,
        city: comp('locality')?.longText ?? comp('postal_town')?.longText ?? null,
        region: comp('administrative_area_level_1')?.shortText ?? null,
        postalCode: comp('postal_code')?.longText ?? null,
        country: comp('country')?.shortText ?? 'US',
        latitude: place.location?.lat() ?? null,
        longitude: place.location?.lng() ?? null,
        googlePlaceId: place.id,
      };
      tokenRef.current = null; // a session ends once details are fetched
      setInput('');
      setSuggestions([]);
      setOpen(false);
      onSelect(result);
    } catch {
      /* ignore — user can retry */
    }
  }

  return (
    <div ref={boxRef} className="relative">
      <input
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onFocus={() => suggestions.length && setOpen(true)}
        placeholder={placeholder}
        className="h-10 w-full rounded-lg border border-border bg-card px-3 text-sm text-foreground outline-none transition-colors focus:border-ring"
      />
      {open && suggestions.length > 0 && (
        <ul className="absolute z-50 mt-1.5 max-h-72 w-full overflow-auto rounded-lg border border-border bg-popover py-1 shadow-lg">
          {suggestions.map((s, i) => {
            const pred = s.placePrediction;
            return (
              <li key={pred?.placeId ?? i}>
                <button
                  type="button"
                  onClick={() => pick(s)}
                  className="flex w-full flex-col gap-0.5 px-3 py-2 text-left hover:bg-secondary"
                >
                  <span className="text-sm font-medium text-foreground">
                    {pred?.mainText?.text ?? pred?.text?.text ?? ''}
                  </span>
                  {pred?.secondaryText?.text && (
                    <span className="text-xs text-muted-foreground">{pred.secondaryText.text}</span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
/* eslint-enable @typescript-eslint/no-explicit-any */
