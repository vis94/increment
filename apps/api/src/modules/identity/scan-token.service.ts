import { createHash, randomBytes } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { scanTokens } from '../../db/schema/fulfillment';

type AnyDb = PgDatabase<any, any, any>;

// ─── Scan access tokens (ADR-008) ─────────────────────────────────────────────
// An event-scoped bearer credential for the door scanner — the auth path that is NOT a Clerk
// cookie (a shared gate device needs no per-staff login). Conceptually an identity/auth
// concern; the table is co-located in the fulfillment schema file only to avoid a circular
// schema import (it FKs events). Only a SHA-256 hash of the token is stored; the raw value is
// returned once at issue time. Instant revocation = set revokedAt (the reason ADR-008 prefers
// server-checked tokens over self-contained JWTs).

const PREFIX = 'scan_';

export interface ResolvedScanToken {
  id: string;
  organizationId: string;
  eventId: string;
  createdByUserId: string;
}

function hash(raw: string): string {
  return createHash('sha256').update(raw).digest('base64url');
}

// Issue a new scan token. Returns the RAW token (show once — it is never recoverable) plus its id.
export async function issueScanToken(
  db: AnyDb,
  input: { organizationId: string; eventId: string; createdByUserId: string; label?: string; expiresAt?: Date | null },
): Promise<{ id: string; token: string }> {
  const raw = PREFIX + randomBytes(32).toString('base64url');
  const [row] = await db
    .insert(scanTokens)
    .values({
      organizationId: input.organizationId,
      eventId: input.eventId,
      createdByUserId: input.createdByUserId,
      label: input.label,
      expiresAt: input.expiresAt ?? null,
      tokenHash: hash(raw),
    })
    .returning({ id: scanTokens.id });
  return { id: row.id, token: raw };
}

// Resolve a raw bearer into its scope, or null if it's not a (valid, live) scan token. Used by
// the AuthGuard to mint a narrow Principal carrying only ticket:scan for the token's org.
export async function resolveScanToken(db: AnyDb, raw: string): Promise<ResolvedScanToken | null> {
  if (!raw.startsWith(PREFIX)) return null;
  const [row] = await db
    .select({
      id: scanTokens.id,
      organizationId: scanTokens.organizationId,
      eventId: scanTokens.eventId,
      createdByUserId: scanTokens.createdByUserId,
      expiresAt: scanTokens.expiresAt,
      revokedAt: scanTokens.revokedAt,
    })
    .from(scanTokens)
    .where(eq(scanTokens.tokenHash, hash(raw)));
  if (!row || row.revokedAt) return null;
  if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) return null;
  return { id: row.id, organizationId: row.organizationId, eventId: row.eventId, createdByUserId: row.createdByUserId };
}

// Revoke a token (instant). Scoped to the org so one tenant can't revoke another's token.
export async function revokeScanToken(db: AnyDb, input: { id: string; organizationId: string }): Promise<boolean> {
  const revoked = await db
    .update(scanTokens)
    .set({ revokedAt: sql`now()` })
    .where(
      and(eq(scanTokens.id, input.id), eq(scanTokens.organizationId, input.organizationId), isNull(scanTokens.revokedAt)),
    )
    .returning({ id: scanTokens.id });
  return revoked.length > 0;
}

export function isScanToken(raw: string): boolean {
  return raw.startsWith(PREFIX);
}
