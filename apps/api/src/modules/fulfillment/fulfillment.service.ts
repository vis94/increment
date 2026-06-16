import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { DB } from '../../db/db.module';
import { signingKeys, ticketScans, tickets } from '../../db/schema/fulfillment';
import { issueScanToken, revokeScanToken } from '../identity/scan-token.service';
import { parseCompactJws, verifyTicketToken, type Ed25519PublicJwk } from './jws';

type AnyDb = PgDatabase<any, any, any>;

export type ScanResultCode = 'ADMITTED' | 'DUPLICATE' | 'REVOKED' | 'INVALID';

export interface ScanOutcome {
  result: ScanResultCode;
  ticketId: string | null;
  redeemedAt: string | null;
}

export interface OfflineScan {
  token: string;
  scannedAt: string; // ISO timestamp recorded at the gate while offline
  device?: string;
  gate?: string;
}

// Fulfillment service (ADR-009): door redemption (INV-8), offline reconciliation, revocation,
// and the public-key (JWKS) + revocation-list feeds the offline scanner syncs. Reads only the
// fulfillment context's own tables; scan-token issue/revoke delegate to identity (HR-2).
@Injectable()
export class FulfillmentService {
  constructor(@Inject(DB) private readonly db: AnyDb) {}

  // Public keys for offline signature verification — active AND retired (a ticket signed by a
  // now-retired key must still verify until the event is over). The kid in each token selects one.
  async getJwks(): Promise<{ keys: Array<Ed25519PublicJwk & { kid: string; use: 'sig'; alg: 'EdDSA'; status: string }> }> {
    const rows = await this.db.select().from(signingKeys);
    return {
      keys: rows.map((k) => ({ kty: 'OKP', crv: 'Ed25519', x: k.publicKey, kid: k.kid, use: 'sig', alg: 'EdDSA', status: k.status })),
    };
  }

  // Online redemption — atomic check-and-set on redeemed_at (INV-8). Every attempt (admit AND
  // reject) is appended to ticket_scans. The token's signature is verified server-side too
  // (defense-in-depth; the scanner already verified it offline).
  async redeemOnline(input: {
    organizationId: string;
    eventId: string;
    token: string;
    device?: string;
    gate?: string;
    scannedByUserId?: string | null;
  }): Promise<ScanOutcome> {
    const ticket = await this.resolveTicket(input.token, input.organizationId, input.eventId);
    if (!ticket) return { result: 'INVALID', ticketId: null, redeemedAt: null };

    if (ticket.revokedAt) {
      await this.recordScan(this.db, input.eventId, ticket.id, 'REVOKED', true, input);
      return { result: 'REVOKED', ticketId: ticket.id, redeemedAt: null };
    }

    const claimed = await this.db
      .update(tickets)
      .set({
        redeemedAt: sql`now()`,
        redeemedByDevice: input.device,
        redeemedGate: input.gate,
        status: 'REDEEMED',
      })
      .where(and(eq(tickets.id, ticket.id), isNull(tickets.redeemedAt), isNull(tickets.revokedAt)))
      .returning({ redeemedAt: tickets.redeemedAt });

    if (claimed.length > 0) {
      await this.recordScan(this.db, input.eventId, ticket.id, 'ADMITTED', true, input);
      return { result: 'ADMITTED', ticketId: ticket.id, redeemedAt: iso(claimed[0].redeemedAt) };
    }

    // 0 rows ⇒ already redeemed, or revoked in a race. Re-read to classify.
    const [now] = await this.db
      .select({ redeemedAt: tickets.redeemedAt, revokedAt: tickets.revokedAt })
      .from(tickets)
      .where(eq(tickets.id, ticket.id));
    const result: ScanResultCode = now.revokedAt ? 'REVOKED' : 'DUPLICATE';
    await this.recordScan(this.db, input.eventId, ticket.id, result, true, input);
    return { result, ticketId: ticket.id, redeemedAt: iso(now.redeemedAt) };
  }

  // Offline reconciliation — first-scan-wins by gate timestamp. Each scan is processed under a
  // row lock: if the ticket is unredeemed, this scan claims it; if it's already redeemed but
  // this scan happened EARLIER, this scan supersedes (it was truly first); otherwise DUPLICATE.
  async reconcileOffline(input: {
    organizationId: string;
    eventId: string;
    scans: OfflineScan[];
  }): Promise<{ results: ScanOutcome[] }> {
    const results: ScanOutcome[] = [];
    for (const s of input.scans) {
      results.push(await this.reconcileOne(input.organizationId, input.eventId, s));
    }
    return { results };
  }

  private async reconcileOne(organizationId: string, eventId: string, s: OfflineScan): Promise<ScanOutcome> {
    const ticket = await this.resolveTicket(s.token, organizationId, eventId);
    if (!ticket) return { result: 'INVALID', ticketId: null, redeemedAt: null };

    const scannedAt = new Date(s.scannedAt);
    return this.db.transaction(async (tx) => {
      const [t] = await tx
        .select({ redeemedAt: tickets.redeemedAt, revokedAt: tickets.revokedAt })
        .from(tickets)
        .where(eq(tickets.id, ticket.id))
        .for('update');

      if (t.revokedAt) {
        await this.recordScan(tx, eventId, ticket.id, 'REVOKED', false, { device: s.device, gate: s.gate }, scannedAt);
        return { result: 'REVOKED' as const, ticketId: ticket.id, redeemedAt: null };
      }

      let result: ScanResultCode;
      if (!t.redeemedAt || scannedAt.getTime() < t.redeemedAt.getTime()) {
        await tx
          .update(tickets)
          .set({ redeemedAt: scannedAt, redeemedByDevice: s.device, redeemedGate: s.gate, status: 'REDEEMED' })
          .where(eq(tickets.id, ticket.id));
        result = 'ADMITTED';
      } else {
        result = 'DUPLICATE';
      }
      await this.recordScan(tx, eventId, ticket.id, result, false, { device: s.device, gate: s.gate }, scannedAt);
      const redeemedAt = result === 'ADMITTED' ? scannedAt : t.redeemedAt;
      return { result, ticketId: ticket.id, redeemedAt: iso(redeemedAt) };
    });
  }

  // Revoke a ticket (refund / cancellation — called by Phase 5 via the fulfillment provider).
  // Feeds the revocation list synced to scanners. Idempotent and tenant-scoped.
  async revokeTicket(input: { ticketId: string; organizationId: string }): Promise<boolean> {
    const revoked = await this.db
      .update(tickets)
      .set({ revokedAt: sql`now()`, status: 'REVOKED' })
      .where(and(eq(tickets.id, input.ticketId), eq(tickets.organizationId, input.organizationId), isNull(tickets.revokedAt)))
      .returning({ id: tickets.id });
    return revoked.length > 0;
  }

  // Revoked ticket ids for an event (for the scanner's revocation-list sync). `since` is an
  // optional cursor (the last revokedAt the scanner saw) for incremental pulls.
  async getRevocationList(input: {
    organizationId: string;
    eventId: string;
    since?: Date;
  }): Promise<{ revoked: Array<{ ticketId: string; revokedAt: string }> }> {
    const conds = [eq(tickets.organizationId, input.organizationId), eq(tickets.eventId, input.eventId), sql`${tickets.revokedAt} is not null`];
    if (input.since) conds.push(gt(tickets.revokedAt, input.since));
    const rows = await this.db
      .select({ ticketId: tickets.id, revokedAt: tickets.revokedAt })
      .from(tickets)
      .where(and(...conds))
      .orderBy(desc(tickets.revokedAt));
    return { revoked: rows.map((r) => ({ ticketId: r.ticketId, revokedAt: iso(r.revokedAt)! })) };
  }

  async issueScanToken(input: {
    organizationId: string;
    eventId: string;
    createdByUserId: string;
    label?: string;
    expiresAt?: Date | null;
  }): Promise<{ id: string; token: string }> {
    return issueScanToken(this.db, input);
  }

  async revokeScanToken(input: { id: string; organizationId: string }): Promise<boolean> {
    return revokeScanToken(this.db, input);
  }

  // Parse + verify a QR token, then load the ticket and confirm it belongs to this org+event.
  // Returns null for any structural/signature/tenant mismatch (⇒ INVALID).
  private async resolveTicket(
    token: string,
    organizationId: string,
    eventId: string,
  ): Promise<{ id: string; revokedAt: Date | null } | null> {
    const parsed = parseCompactJws(token);
    if (!parsed) return null;

    const [key] = await this.db.select({ x: signingKeys.publicKey }).from(signingKeys).where(eq(signingKeys.kid, parsed.header.kid));
    if (!key) return null;
    const jwk: Ed25519PublicJwk = { kty: 'OKP', crv: 'Ed25519', x: key.x };
    if (!verifyTicketToken(parsed, jwk)) return null;

    const [t] = await this.db
      .select({ id: tickets.id, organizationId: tickets.organizationId, eventId: tickets.eventId, revokedAt: tickets.revokedAt })
      .from(tickets)
      .where(eq(tickets.id, parsed.payload.ticket_id));
    if (!t || t.organizationId !== organizationId || t.eventId !== eventId) return null;
    return { id: t.id, revokedAt: t.revokedAt };
  }

  private async recordScan(
    db: AnyDb,
    eventId: string,
    ticketId: string,
    result: ScanResultCode,
    online: boolean,
    meta: { device?: string; gate?: string; scannedByUserId?: string | null },
    scannedAt?: Date,
  ): Promise<void> {
    await db.insert(ticketScans).values({
      ticketId,
      eventId,
      result,
      device: meta.device,
      gate: meta.gate,
      online,
      scannedByUserId: meta.scannedByUserId ?? null,
      ...(scannedAt ? { scannedAt } : {}),
    });
  }
}

function iso(d: Date | null): string | null {
  return d ? d.toISOString() : null;
}
