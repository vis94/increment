import { pgTable, uuid, text, jsonb, timestamp, index } from 'drizzle-orm/pg-core';
import { organizations, users } from './identity';

// ─── Audit log (INV-9, ADR-012) ──────────────────────────────────────────────
// Cross-cutting infrastructure, not a bounded context. An APPEND-ONLY record of every
// privileged or money-/PII-affecting action taken through an admin or support surface
// (refund, fee change, org suspension, impersonation, manual ticket issuance, PII
// export/delete). Rows are never updated or deleted. The admin/support tooling (Phase 6)
// writes here via each module's provider — there is no privileged back-door around the
// invariants. `target` is stored as (type, id-as-text) so any table can be referenced
// without a forest of nullable FKs; `metadata` captures before/after detail.
export const auditLog = pgTable(
  'audit_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    actorUserId: uuid('actor_user_id').references(() => users.id), // NULL ⇒ system/automated
    actorType: text('actor_type').notNull().default('USER'), // 'USER' | 'ADMIN' | 'SYSTEM'
    action: text('action').notNull(), // e.g. 'refund.issue', 'org.suspend', 'support.impersonate'
    targetType: text('target_type'), // e.g. 'order' | 'organization' | 'ticket' | 'user'
    targetId: text('target_id'),
    organizationId: uuid('organization_id').references(() => organizations.id), // tenant scope, where applicable
    metadata: jsonb('metadata'), // before/after, reason, request context
    ip: text('ip'),
    userAgent: text('user_agent'), // client UA at the time of the action (INV-9 forensics)
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('audit_log_target_idx').on(t.targetType, t.targetId),
    index('audit_log_org_idx').on(t.organizationId),
    index('audit_log_actor_idx').on(t.actorUserId),
    index('audit_log_created_idx').on(t.createdAt),
  ],
);
