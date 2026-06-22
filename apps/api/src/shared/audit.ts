import type { PgDatabase } from 'drizzle-orm/pg-core';
import { auditLog } from '../db/schema/audit';
import { getRequestContext } from './request-context';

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
  userAgent?: string | null;
}

export async function recordAudit(db: AnyDb, entry: AuditEntry): Promise<void> {
  // Fall back to the ambient request context (set by requestContextMiddleware) so every privileged
  // action gets its origin recorded without each caller threading it. An explicit value still wins;
  // worker/system actions have no request context (→ null), which is correct.
  const ctx = getRequestContext();
  await db.insert(auditLog).values({
    action: entry.action,
    actorUserId: entry.actorUserId ?? null,
    actorType: entry.actorType ?? (entry.actorUserId ? 'USER' : 'SYSTEM'),
    targetType: entry.targetType,
    targetId: entry.targetId,
    organizationId: entry.organizationId ?? null,
    metadata: entry.metadata,
    ip: entry.ip ?? ctx?.ip ?? null,
    userAgent: entry.userAgent ?? ctx?.userAgent ?? null,
  });
}
