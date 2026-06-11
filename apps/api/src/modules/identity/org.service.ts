import { eq } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { organizationMemberships, organizations, roles } from '../../db/schema/identity';
import { ConflictError } from '../../shared/errors';
import { ROLE } from './roles';

type AnyDb = PgDatabase<any, any, any>;

// Self-serve org signup (§1): create the organization and make the caller its org.owner.
export async function createOrganizationWithOwner(
  db: AnyDb,
  params: { name: string; slug: string; ownerUserId: string },
): Promise<{ id: string; name: string; slug: string }> {
  return db.transaction(async (tx) => {
    const ownerRole = await tx.select().from(roles).where(eq(roles.key, ROLE.ORG_OWNER)).limit(1);
    if (!ownerRole.length) {
      throw new Error('org.owner role not seeded — run the role seed');
    }

    const existing = await tx
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.slug, params.slug))
      .limit(1);
    if (existing.length) throw new ConflictError(`slug "${params.slug}" is taken`);

    const [org] = await tx
      .insert(organizations)
      .values({ name: params.name, slug: params.slug })
      .returning({ id: organizations.id, name: organizations.name, slug: organizations.slug });

    await tx.insert(organizationMemberships).values({
      userId: params.ownerUserId,
      organizationId: org.id,
      roleId: ownerRole[0].id,
    });

    return org;
  });
}
