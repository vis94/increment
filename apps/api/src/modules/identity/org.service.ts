import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { organizationMemberships, organizations, roles, users } from '../../db/schema/identity';
import { ConflictError } from '../../shared/errors';
import { ROLE } from './roles';

type AnyDb = PgDatabase<any, any, any>;

// Public (non-PII) view of an organization — what buyers/discovery may see.
export interface PublicOrganization {
  id: string;
  name: string;
  slug: string;
}

// Identity's public read seam for the discovery context (HR-2): resolve an org by its slug
// (the /e/:orgSlug/... URL) and batch-fetch public org info for a listing — without other
// modules touching the organizations table.
export async function getPublicOrganizationBySlug(
  db: AnyDb,
  slug: string,
): Promise<PublicOrganization | null> {
  const [org] = await db
    .select({ id: organizations.id, name: organizations.name, slug: organizations.slug })
    .from(organizations)
    .where(eq(organizations.slug, slug));
  return org ?? null;
}

export async function getPublicOrganizationsByIds(
  db: AnyDb,
  ids: string[],
): Promise<PublicOrganization[]> {
  if (ids.length === 0) return [];
  return db
    .select({ id: organizations.id, name: organizations.name, slug: organizations.slug })
    .from(organizations)
    .where(inArray(organizations.id, ids));
}

// ── Connect / settlement seam (HR-2) ────────────────────────────────────────────────────────
// identity owns the organizations table; settlement (which owns the Stripe SDK, HR-1) drives KYC
// and calls these functions to read/write an org's Connect state — never the table directly. One
// dependency direction (settlement → identity); the org row stays identity's to write.

export interface OrgConnectStatus {
  stripeAccountId: string | null;
  chargesEnabled: boolean; // org may sell once true (gated at publish — catalog reads this)
  payoutsEnabled: boolean;
  connectDetailsSubmitted: boolean;
}

export async function getConnectStatus(db: AnyDb, orgId: string): Promise<OrgConnectStatus | null> {
  const [org] = await db
    .select({
      stripeAccountId: organizations.stripeAccountId,
      chargesEnabled: organizations.chargesEnabled,
      payoutsEnabled: organizations.payoutsEnabled,
      connectDetailsSubmitted: organizations.connectDetailsSubmitted,
    })
    .from(organizations)
    .where(eq(organizations.id, orgId));
  return org ?? null;
}

// First onboarding: bind the freshly-created Stripe account to the org. Idempotent — only sets
// the id when it isn't already set, so a retried onboarding never clobbers an existing account.
export async function setConnectAccountId(db: AnyDb, orgId: string, accountId: string): Promise<void> {
  await db
    .update(organizations)
    .set({ stripeAccountId: accountId })
    .where(and(eq(organizations.id, orgId), isNull(organizations.stripeAccountId)));
}

// Resolve the org that owns a Stripe connected account (payout.* events arrive keyed by the
// connected account id, not our org id). Settlement reads this through the seam (HR-2).
export async function getOrgIdByStripeAccount(db: AnyDb, accountId: string): Promise<string | null> {
  const [org] = await db
    .select({ id: organizations.id })
    .from(organizations)
    .where(eq(organizations.stripeAccountId, accountId));
  return org?.id ?? null;
}

// Sync capability flags from Stripe, keyed by the connected account id (the account.updated
// webhook and the return-from-onboarding refresh both land here).
export async function applyConnectStatus(
  db: AnyDb,
  status: {
    stripeAccountId: string;
    chargesEnabled: boolean;
    payoutsEnabled: boolean;
    detailsSubmitted: boolean;
  },
): Promise<void> {
  await db
    .update(organizations)
    .set({
      chargesEnabled: status.chargesEnabled,
      payoutsEnabled: status.payoutsEnabled,
      connectDetailsSubmitted: status.detailsSubmitted,
    })
    .where(eq(organizations.stripeAccountId, status.stripeAccountId));
}

// Identity read seam (HR-2): resolve buyer emails for a set of user ids — used by organizer
// reporting to label orders without other modules touching the users table.
export async function getUsersByIds(db: AnyDb, ids: string[]): Promise<{ id: string; email: string }[]> {
  if (ids.length === 0) return [];
  return db.select({ id: users.id, email: users.email }).from(users).where(inArray(users.id, ids));
}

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
