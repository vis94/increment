import { eq, sql } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { platformFlags } from '../db/schema/platform';

type AnyDb = PgDatabase<any, any, any>;

// Cross-cutting platform switches (like shared/audit.ts). The global maintenance-mode kill switch:
// admin writes it, the ordering hot path reads it — both here, neither touches the other's tables.
export const MAINTENANCE_MODE = 'maintenance_mode';

export interface MaintenanceState {
  enabled: boolean;
  note: string | null;
  updatedAt: Date | null;
}

// Hot-path read (called on createHold/createOrder). A single indexed PK lookup; cheap at our scale.
// Could gain a short-TTL in-memory cache later if the order path becomes read-bound.
export async function isMaintenanceMode(db: AnyDb): Promise<boolean> {
  const [row] = await db
    .select({ enabled: platformFlags.enabled })
    .from(platformFlags)
    .where(eq(platformFlags.key, MAINTENANCE_MODE));
  return row?.enabled ?? false;
}

export async function getMaintenanceState(db: AnyDb): Promise<MaintenanceState> {
  const [row] = await db.select().from(platformFlags).where(eq(platformFlags.key, MAINTENANCE_MODE));
  return { enabled: row?.enabled ?? false, note: row?.note ?? null, updatedAt: row?.updatedAt ?? null };
}

export async function setMaintenanceMode(
  db: AnyDb,
  input: { enabled: boolean; note: string | null },
): Promise<MaintenanceState> {
  await db
    .insert(platformFlags)
    .values({ key: MAINTENANCE_MODE, enabled: input.enabled, note: input.note })
    .onConflictDoUpdate({
      target: platformFlags.key,
      set: { enabled: input.enabled, note: input.note, updatedAt: sql`now()` },
    });
  return getMaintenanceState(db);
}
