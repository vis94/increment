import { and, eq, isNull, sql } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { tickets } from '../../db/schema/fulfillment';

type AnyDb = PgDatabase<any, any, any>;

// ─── revoke-tickets worker (F10, HR-6) ────────────────────────────────────────
// Revokes every still-valid ticket on an order — driven by the transactional outbox (a full
// refund/cancellation enqueues `revoke-tickets`). At-least-once, so it MUST be idempotent: the
// `revoked_at IS NULL` guard makes a retry a no-op. Revoked tickets feed the scanner revocation
// list (getRevocationList), so a refunded ticket is rejected at the door once scanners sync.
// Tenant-scoped (INV-3) by the organizationId carried on the job.
export async function revokeTicketsForOrder(
  db: AnyDb,
  params: { orderId: string; organizationId: string },
): Promise<{ revoked: number }> {
  const revoked = await db
    .update(tickets)
    .set({ revokedAt: sql`now()`, status: 'REVOKED' })
    .where(
      and(
        eq(tickets.orderId, params.orderId),
        eq(tickets.organizationId, params.organizationId),
        isNull(tickets.revokedAt),
      ),
    )
    .returning({ id: tickets.id });
  return { revoked: revoked.length };
}
