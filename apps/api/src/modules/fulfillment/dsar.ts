import { desc, eq } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { tickets } from '../../db/schema/fulfillment';

type AnyDb = PgDatabase<any, any, any>;

// Fulfillment's DSAR seam (Phase 6, ADR-012). Fulfillment owns `tickets`, so the PII export read
// and the attendee-PII scrub live here; the support DSAR orchestrator calls them (HR-2).

export interface DsarTicket {
  id: string;
  eventId: string;
  status: string;
  issuedAt: string | null;
}

export async function ticketsForBuyerDsar(db: AnyDb, userId: string): Promise<DsarTicket[]> {
  const rows = await db
    .select({ id: tickets.id, eventId: tickets.eventId, status: tickets.status, issuedAt: tickets.issuedAt })
    .from(tickets)
    .where(eq(tickets.buyerId, userId))
    .orderBy(desc(tickets.issuedAt))
    .limit(1000);
  return rows.map((r) => ({
    id: r.id,
    eventId: r.eventId,
    status: r.status,
    issuedAt: r.issuedAt ? new Date(r.issuedAt).toISOString() : null,
  }));
}

// Scrub attendee PII (name/email) from a buyer's tickets on erasure. The signed token stays (it
// carries no PII, HR-8) and the ticket remains valid for entry; only the personal data is removed.
export async function anonymizeAttendeePiiForBuyer(db: AnyDb, userId: string): Promise<number> {
  const updated = await db
    .update(tickets)
    .set({ attendeeName: null, attendeeEmail: null })
    .where(eq(tickets.buyerId, userId))
    .returning({ id: tickets.id });
  return updated.length;
}
