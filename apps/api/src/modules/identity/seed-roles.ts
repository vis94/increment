import { eq } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { roles, rolePermissions } from '../../db/schema/identity';
import { ROLE_DEFINITIONS } from './roles';

type AnyDb = PgDatabase<any, any, any>;

// Idempotent: inserts the v1 roles (platform.admin, org.owner) and their permission
// mappings. Safe to run on every deploy. New tiers added later are just more rows here.
export async function ensureRolesSeeded(db: AnyDb): Promise<void> {
  for (const def of ROLE_DEFINITIONS) {
    await db
      .insert(roles)
      .values({ key: def.key, name: def.name, scope: def.scope })
      .onConflictDoNothing({ target: roles.key });

    const [role] = await db.select().from(roles).where(eq(roles.key, def.key)).limit(1);
    if (!role) continue;

    if (def.permissions.length) {
      await db
        .insert(rolePermissions)
        .values(def.permissions.map((permissionKey) => ({ roleId: role.id, permissionKey })))
        .onConflictDoNothing();
    }
  }
}
