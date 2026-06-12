import 'dotenv/config';
import { and, eq } from 'drizzle-orm';
import { createDb } from './client';
import { organizations } from './schema/identity';
import { events, ticketTypes } from './schema/catalog';
import { ticketInventory } from './schema/ordering';

// Staging/demo catalog seed: an organization + a PUBLISHED event + one GA ticket type with
// inventory — i.e. something a guest can actually buy, so the checkout saga can be exercised
// end-to-end against a deployed environment. Idempotent (safe to re-run). Prints the ids the
// verification needs for POST /holds and POST /orders.
//
// Run after migrations + `npm run seed` (RBAC). Locally or against staging:
//   DATABASE_URL=<...> node --import tsx src/db/seed-catalog.ts   (or node dist/db/seed-catalog.js)

const ORG_SLUG = 'staging-demo';
const EVENT_SLUG = 'demo-show';
const TT_NAME = 'General Admission';
const PRICE_CENTS = 2500; // $25.00
const TOTAL = 100;

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  const db = createDb();

  // Org (idempotent via unique slug).
  await db
    .insert(organizations)
    .values({ name: 'Staging Demo Org', slug: ORG_SLUG })
    .onConflictDoNothing({ target: organizations.slug });
  const [org] = await db.select().from(organizations).where(eq(organizations.slug, ORG_SLUG));

  // Published event (idempotent via unique (organizationId, slug)).
  await db
    .insert(events)
    .values({
      organizationId: org.id,
      title: 'Demo Show',
      slug: EVENT_SLUG,
      status: 'PUBLISHED',
      currency: 'USD',
    })
    .onConflictDoNothing({ target: [events.organizationId, events.slug] });
  const [event] = await db
    .select()
    .from(events)
    .where(and(eq(events.organizationId, org.id), eq(events.slug, EVENT_SLUG)));

  // Ticket type (no unique constraint on name → check-then-insert for idempotency).
  let [tt] = await db
    .select()
    .from(ticketTypes)
    .where(and(eq(ticketTypes.eventId, event.id), eq(ticketTypes.name, TT_NAME)));
  if (!tt) {
    [tt] = await db
      .insert(ticketTypes)
      .values({
        eventId: event.id,
        organizationId: org.id,
        name: TT_NAME,
        priceCents: PRICE_CENTS,
        currency: 'USD',
        quantityTotal: TOTAL,
        status: 'ACTIVE',
      })
      .returning();
  }

  // Inventory row (PK = ticketTypeId → idempotent).
  await db
    .insert(ticketInventory)
    .values({ ticketTypeId: tt.id, total: TOTAL, sold: 0, held: 0 })
    .onConflictDoNothing({ target: ticketInventory.ticketTypeId });

  // eslint-disable-next-line no-console
  console.log(
    JSON.stringify(
      { organizationId: org.id, eventId: event.id, ticketTypeId: tt.id, priceCents: PRICE_CENTS, total: TOTAL },
      null,
      2,
    ),
  );
}

void main()
  .then(() => {
    // eslint-disable-next-line no-console
    console.log('catalog seed complete');
    process.exit(0);
  })
  .catch((err) => {
    // eslint-disable-next-line no-console
    console.error(err);
    process.exit(1);
  });
