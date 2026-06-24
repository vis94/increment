import { pgTable, text, boolean, timestamp } from 'drizzle-orm/pg-core';

// ─── Platform flags (cross-cutting infra, not a bounded context) ──────────────
// A tiny key→boolean store for platform-wide operational switches — currently the global
// maintenance-mode kill switch (9.6), which halts ALL new holds/orders without a deploy (an
// incident safety valve, distinct from per-org suspension). Like the audit log, this is shared
// infrastructure: admin writes it, ordering reads it, both via shared/platform-flags.ts (HR-2 —
// neither reads the other's tables). The "who/when toggled" is captured in the audit log (INV-9).
export const platformFlags = pgTable('platform_flags', {
  key: text('key').primaryKey(),
  enabled: boolean('enabled').notNull().default(false),
  note: text('note'), // operator's reason, surfaced to ops
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
