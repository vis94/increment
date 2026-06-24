import { eq, inArray } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { organizationMemberships, rolePermissions, roles } from '../../db/schema/identity';
import { ROLE } from './roles';
import type { Principal } from './principal';

type AnyDb = PgDatabase<any, any, any>;

// Resolve a user's memberships → roles → permissions into a Principal. Platform admins are
// detected by a membership whose role has PLATFORM scope (seeded against a synthetic
// platform org — see seed-roles.ts); they bypass org scoping.
export async function buildPrincipal(
  db: AnyDb,
  user: { id: string; email: string },
): Promise<Principal> {
  const memberships = await db
    .select({
      orgId: organizationMemberships.organizationId,
      roleId: organizationMemberships.roleId,
      roleKey: roles.key,
      roleScope: roles.scope,
    })
    .from(organizationMemberships)
    .innerJoin(roles, eq(roles.id, organizationMemberships.roleId))
    .where(eq(organizationMemberships.userId, user.id));

  const roleIds = [...new Set(memberships.map((m) => m.roleId))];
  const perms = roleIds.length
    ? await db.select().from(rolePermissions).where(inArray(rolePermissions.roleId, roleIds))
    : [];

  const permsByRole = new Map<string, string[]>();
  for (const p of perms) {
    const list = permsByRole.get(p.roleId) ?? [];
    list.push(p.permissionKey);
    permsByRole.set(p.roleId, list);
  }

  const byOrg: Record<string, string[]> = {};
  const platformPermissions: string[] = [];
  let isPlatformAdmin = false;
  for (const m of memberships) {
    if (m.roleScope === 'PLATFORM') {
      // Platform memberships are bound to a synthetic platform org; never expose it as a tenant.
      // platform.admin is the all-access super-role; other platform roles (e.g. support.agent)
      // contribute platform-scoped permissions used by the /support & /admin operational surfaces.
      if (m.roleKey === ROLE.PLATFORM_ADMIN) isPlatformAdmin = true;
      else platformPermissions.push(...(permsByRole.get(m.roleId) ?? []));
      continue;
    }
    byOrg[m.orgId] = [...(byOrg[m.orgId] ?? []), ...(permsByRole.get(m.roleId) ?? [])];
  }

  return {
    userId: user.id,
    email: user.email,
    isPlatformAdmin,
    platformPermissions: [...new Set(platformPermissions)],
    memberships: byOrg,
    // MFA status isn't a DB fact — the AuthGuard sets it from the verified identity (9.6).
    // Defaults false so any path that doesn't set it is treated as "no MFA".
    mfaEnabled: false,
  };
}
