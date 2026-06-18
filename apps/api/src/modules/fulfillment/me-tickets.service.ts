import { Inject, Injectable } from '@nestjs/common';
import QRCode from 'qrcode';
import { desc, eq } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { DB } from '../../db/db.module';
import { tickets } from '../../db/schema/fulfillment';
import { CATALOG_PROVIDER, type CatalogProvider } from '../catalog/catalog-provider';

type AnyDb = PgDatabase<any, any, any>;

export interface MyTicket {
  id: string;
  eventId: string;
  eventTitle: string | null;
  eventStartsAt: string | null;
  ticketTypeName: string | null;
  status: string;
  // The QR payload rendered as a PNG data URL (server-side, reusing the email QR lib). Null for a
  // revoked ticket or one not yet signed — the UI shows the status instead of a scannable code.
  qrDataUrl: string | null;
}

// Buyer self-service tickets (Phase 6, §4.2). Fulfillment owns `tickets`; event/type labels come
// from the catalog seam (HR-2). Scoped to the authenticated buyer — their own tickets only. The QR
// is generated here (the signed token is already public, HR-8) so the web needs no QR dependency.
@Injectable()
export class MeTicketsService {
  constructor(
    @Inject(DB) private readonly db: AnyDb,
    @Inject(CATALOG_PROVIDER) private readonly catalog: CatalogProvider,
  ) {}

  async tickets(userId: string): Promise<MyTicket[]> {
    const rows = await this.db
      .select({
        id: tickets.id,
        eventId: tickets.eventId,
        ticketTypeId: tickets.ticketTypeId,
        status: tickets.status,
        token: tickets.token,
      })
      .from(tickets)
      .where(eq(tickets.buyerId, userId))
      .orderBy(desc(tickets.issuedAt))
      .limit(500);
    if (rows.length === 0) return [];

    const eventIds = [...new Set(rows.map((r) => r.eventId))];
    const events = await Promise.all(eventIds.map((id) => this.catalog.getEvent(id)));
    const eventById = new Map(events.filter((e): e is NonNullable<typeof e> => !!e).map((e) => [e.id, e]));
    // Ticket-type names, batched per event.
    const typeLists = await Promise.all(eventIds.map((id) => this.catalog.getTicketTypes(id)));
    const typeNameById = new Map<string, string>();
    for (const list of typeLists) for (const t of list) typeNameById.set(t.id, t.name);

    return Promise.all(
      rows.map(async (r) => {
        const ev = eventById.get(r.eventId);
        const scannable = r.status === 'ISSUED' && !!r.token;
        return {
          id: r.id,
          eventId: r.eventId,
          eventTitle: ev?.title ?? null,
          eventStartsAt: ev?.startsAt ? new Date(ev.startsAt).toISOString() : null,
          ticketTypeName: typeNameById.get(r.ticketTypeId) ?? null,
          status: r.status,
          qrDataUrl: scannable ? await QRCode.toDataURL(r.token!, { width: 320, margin: 1 }) : null,
        };
      }),
    );
  }
}
