import type { PgDatabase } from 'drizzle-orm/pg-core';
import { auditLog } from '../db/schema/audit';

type AnyDb = PgDatabase<any, any, any>;

// Append-only audit trail (INV-9, ADR-012). A thin cross-cutting writer — the audit log is NOT a
// bounded context's table, so any privileged/money-/PII-affecting action records here through this
// helper. Call it inside the SAME transaction as the state change it describes, so the audit row
// and the effect commit together (or not at all). Rows are never updated or deleted.
export interface AuditEntry {
  action: string; // e.g. 'refund.issue'
  actorUserId?: string | null; // the acting user; null/omitted ⇒ system/webhook
  actorType?: 'USER' | 'ADMIN' | 'SYSTEM';
  targetType?: string; // 'order' | 'organization' | 'ticket' | …
  targetId?: string;
  organizationId?: string | null; // tenant scope, where applicable (INV-3)
  metadata?: Record<string, unknown>; // before/after, amounts, reason, request context
  ip?: string | null;
}

export async function recordAudit(db: AnyDb, entry: AuditEntry): Promise<void> {
  await db.insert(auditLog).values({
    action: entry.action,
    actorUserId: entry.actorUserId ?? null,
    actorType: entry.actorType ?? (entry.actorUserId ? 'USER' : 'SYSTEM'),
    targetType: entry.targetType,
    targetId: entry.targetId,
    organizationId: entry.organizationId ?? null,
    metadata: entry.metadata,
    ip: entry.ip ?? null,
  });
}
