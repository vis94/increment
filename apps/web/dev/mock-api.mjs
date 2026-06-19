// Local dev mock of the discovery API — lets you iterate on the buyer surface (Discover, event
// detail, …) with realistic data and ZERO backend setup (no Postgres, no NestJS, no seed).
//
//   npm run mock        # this server on :3000
//   npm run dev         # Next.js on :3001  (apiGet/'/api' default to API_URL ?? :3000)
//   npm run dev:local   # both at once
//
// NOT part of the app — never imported by it. For real data instead, point apps/web/.env.local
// at staging:  API_URL=https://<increment-api host>  (then just `npm run dev`).
import { createServer } from 'node:http';

const iso = (s) => new Date(s).toISOString();

// EventCard[] shape — see apps/web/src/lib/types.ts
const events = [
  { id: '1', title: 'Sunwave Festival 2026', slug: 'sunwave-2026', description: "Three days. Forty artists across five stages. The West Coast's biggest open-air weekend returns.", startsAt: iso('2026-06-28T18:00:00-07:00'), endsAt: iso('2026-06-30T23:00:00-07:00'), timezone: 'America/Los_Angeles', currency: 'USD', organization: { name: 'Golden Gate Park', slug: 'ggp' }, priceFromCents: 12000 },
  { id: '2', title: 'Neon Dusk', slug: 'neon-dusk', description: 'An immersive audiovisual night with resident DJs and a custom light rig.', startsAt: iso('2026-06-21T21:00:00-07:00'), endsAt: null, timezone: 'America/Los_Angeles', currency: 'USD', organization: { name: 'The Fillmore', slug: 'fillmore' }, priceFromCents: 4500 },
  { id: '3', title: 'Midnight Comedy Hour', slug: 'midnight-comedy', description: 'Late-night stand-up with a rotating lineup of touring comics.', startsAt: iso('2026-06-22T20:00:00-07:00'), endsAt: null, timezone: 'America/Los_Angeles', currency: 'USD', organization: { name: 'Comedy Cellar', slug: 'cellar' }, priceFromCents: 2800 },
  { id: '4', title: 'Warriors vs. Celtics', slug: 'warriors-celtics', description: 'Regular-season showdown at Chase Center.', startsAt: iso('2026-06-24T19:30:00-07:00'), endsAt: null, timezone: 'America/Los_Angeles', currency: 'USD', organization: { name: 'Chase Center', slug: 'chase' }, priceFromCents: 8900 },
  { id: '5', title: 'Hamlet, Reimagined', slug: 'hamlet-reimagined', description: 'A bold, modern staging of the classic tragedy.', startsAt: iso('2026-06-25T19:00:00-07:00'), endsAt: null, timezone: 'America/Los_Angeles', currency: 'USD', organization: { name: 'Curran Theatre', slug: 'curran' }, priceFromCents: 5200 },
  { id: '6', title: 'Phoebe & the Echoes', slug: 'phoebe-echoes', description: 'Indie-folk headliner with full band.', startsAt: iso('2026-06-29T20:00:00-07:00'), endsAt: null, timezone: 'America/Los_Angeles', currency: 'USD', organization: { name: 'The Independent', slug: 'independent' }, priceFromCents: 3800 },
  { id: '7', title: 'Late Night Jazz', slug: 'late-night-jazz', description: 'An intimate evening of contemporary jazz.', startsAt: iso('2026-07-02T21:00:00-07:00'), endsAt: null, timezone: 'America/Los_Angeles', currency: 'USD', organization: { name: 'SFJAZZ Center', slug: 'sfjazz' }, priceFromCents: 4000 },
  { id: '8', title: 'Open Decks: Vinyl Night', slug: 'vinyl-night', description: 'Bring a record, take a slot. All-vinyl open decks.', startsAt: iso('2026-07-05T22:00:00-07:00'), endsAt: null, timezone: 'America/Los_Angeles', currency: 'USD', organization: { name: 'Monarch', slug: 'monarch' }, priceFromCents: 1500 },
  { id: '9', title: 'Sunset Rooftop Social', slug: 'rooftop-social', description: 'Golden-hour rooftop party with city views.', startsAt: iso('2026-07-06T16:00:00-07:00'), endsAt: null, timezone: 'America/Los_Angeles', currency: 'USD', organization: { name: 'El Techo', slug: 'eltecho' }, priceFromCents: 0 },
];

// Per-event venue + category + subtitle. Give most a real cover image (seeded placeholders);
// leave one image NULL to exercise the buyer-UI poster fallback.
const venue = (name, city, region) => ({
  id: `${name}-v`, name, address1: null, address2: null, city, region,
  postalCode: null, country: 'US', latitude: null, longitude: null,
});
const META = {
  'sunwave-2026': { category: 'festival', subtitle: 'Three days · five stages', venue: venue('Golden Gate Park', 'San Francisco', 'CA') },
  'neon-dusk': { category: 'music', venue: venue('The Fillmore', 'San Francisco', 'CA') },
  'midnight-comedy': { category: 'comedy', venue: venue('Comedy Cellar', 'San Francisco', 'CA') },
  'warriors-celtics': { category: 'sports', venue: venue('Chase Center', 'San Francisco', 'CA') },
  'hamlet-reimagined': { category: 'theater', venue: venue('Curran Theatre', 'San Francisco', 'CA') },
  'phoebe-echoes': { category: 'music', venue: venue('The Independent', 'San Francisco', 'CA') },
  'late-night-jazz': { category: 'music', venue: venue('SFJAZZ Center', 'San Francisco', 'CA') },
  'vinyl-night': { category: 'nightlife', venue: venue('Monarch', 'San Francisco', 'CA') },
  'rooftop-social': { category: 'nightlife', venue: venue('El Techo', 'San Francisco', 'CA') },
};
for (const e of events) {
  e.imageUrl = e.slug === 'vinyl-night' ? null : `https://picsum.photos/seed/${e.slug}/800/800`;
  const m = META[e.slug] ?? {};
  e.category = m.category ?? null;
  e.subtitle = m.subtitle ?? null;
  e.venue = m.venue ?? null;
}

// EventPage shape (single event detail) — see apps/web/src/lib/types.ts
function eventDetail(ev) {
  return {
    id: ev.id, title: ev.title, subtitle: ev.subtitle, slug: ev.slug, description: ev.description,
    imageUrl: ev.imageUrl, category: ev.category, ageRestriction: ev.slug === 'vinyl-night' ? 'AGES_21_PLUS' : null,
    doorsAt: null, startsAt: ev.startsAt, endsAt: ev.endsAt, timezone: ev.timezone, currency: ev.currency,
    organization: ev.organization, venue: ev.venue,
    refundPolicy: 'All sales final. Tickets are non-refundable but may be transferred.',
    infoSections: [
      { heading: 'Parking', body: 'Paid lots adjacent to the venue; rideshare drop-off on the south side.' },
      { heading: 'Accessibility', body: 'Wheelchair-accessible entrances and viewing areas. Email us for accommodations.' },
    ],
    ticketTypes: [
      { id: `${ev.id}-ga`, name: 'General Admission', description: 'Standing room, all ages.', priceCents: ev.priceFromCents, currency: ev.currency, maxPerOrder: 8, available: 120, soldOut: false },
      { id: `${ev.id}-vip`, name: 'VIP', description: 'Front section + dedicated bar.', priceCents: ev.priceFromCents + 6000, currency: ev.currency, maxPerOrder: 4, available: 12, soldOut: false },
    ],
  };
}

const json = (res, body) => {
  res.setHeader('content-type', 'application/json');
  res.setHeader('access-control-allow-origin', '*');
  res.end(JSON.stringify(body));
};

createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost:3000');
  const path = url.pathname;

  if (path === '/events') return json(res, events);

  // GET /e/:orgSlug/:eventSlug  (public event detail)
  const m = path.match(/^\/e\/([^/]+)\/([^/]+)$/);
  if (m) {
    const ev = events.find((e) => e.organization.slug === m[1] && e.slug === m[2]);
    if (!ev) { res.statusCode = 404; return json(res, { message: 'Not found' }); }
    return json(res, eventDetail(ev));
  }

  if (path === '/healthz' || path === '/readyz') return json(res, { status: 'ok' });

  res.statusCode = 404;
  json(res, { message: `mock-api: no handler for ${path}` });
}).listen(3000, () => console.log('▲ mock-api on http://localhost:3000  (GET /events, /e/:org/:event)'));
