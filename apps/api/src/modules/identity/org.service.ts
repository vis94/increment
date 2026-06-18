import { and, desc, eq, ilike, inArray, isNull, or } from 'drizzle-orm';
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
  suspended: boolean; // platform-admin suspension halts selling regardless of Connect state
}

export async function getConnectStatus(db: AnyDb, orgId: string): Promise<OrgConnectStatus | null> {
  const [org] = await db
    .select({
      stripeAccountId: organizations.stripeAccountId,
      chargesEnabled: organizations.chargesEnabled,
      payoutsEnabled: organizations.payoutsEnabled,
      connectDetailsSubmitted: organizations.connectDetailsSubmitted,
      suspendedAt: organizations.suspendedAt,
    })
    .from(organizations)
    .where(eq(organizations.id, orgId));
  if (!org) return null;
  return {
    stripeAccountId: org.stripeAccountId,
    chargesEnabled: org.chargesEnabled,
    payoutsEnabled: org.payoutsEnabled,
    connectDetailsSubmitted: org.connectDetailsSubmitted,
    suspended: org.suspendedAt != null,
  };
}

// ── Platform-admin seam (Phase 6, ADR-012) ──────────────────────────────────────────────────
// The admin console owns no tables (HR-2); it suspends/configures orgs through these identity
// functions and audit-logs the action itself. These never bypass an invariant — a suspended org
// simply can't sell (gated in catalog/ordering), and a fee override is the same data-driven fee
// the order path already resolves (INV-5). No code branches on a role name (INV-6).

// Cross-tenant org row for the admin console. PII-light: org-level config + state, no buyer data.
export interface AdminOrganization {
  id: string;
  name: string;
  slug: string;
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
  connectDetailsSubmitted: boolean;
  feeBps: number | null;
  feeFlatCents: number | null;
  suspendedAt: Date | null;
  suspendedReason: string | null;
  createdAt: Date;
}

function toAdminOrganization(row: typeof organizations.$inferSelect): AdminOrganization {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    chargesEnabled: row.chargesEnabled,
    payoutsEnabled: row.payoutsEnabled,
    connectDetailsSubmitted: row.connectDetailsSubmitted,
    feeBps: row.feeBps,
    feeFlatCents: row.feeFlatCents,
    suspendedAt: row.suspendedAt,
    suspendedReason: row.suspendedReason,
    createdAt: row.createdAt,
  };
}

// Admin org lookup. Optional case-insensitive name/slug filter; capped result set.
export async function listOrganizationsForAdmin(
  db: AnyDb,
  opts: { query?: string; limit?: number } = {},
): Promise<AdminOrganization[]> {
  const limit = Math.min(opts.limit ?? 100, 200);
  const q = opts.query?.trim();
  const where = q ? or(ilike(organizations.name, `%${q}%`), ilike(organizations.slug, `%${q}%`)) : undefined;
  const rows = await db
    .select()
    .from(organizations)
    .where(where)
    .orderBy(desc(organizations.createdAt))
    .limit(limit);
  return rows.map(toAdminOrganization);
}

export async function getOrganizationForAdmin(db: AnyDb, orgId: string): Promise<AdminOrganization | null> {
  const [row] = await db.select().from(organizations).where(eq(organizations.id, orgId)).limit(1);
  return row ? toAdminOrganization(row) : null;
}

// Suspend / unsuspend. Returns false if no such org (so the caller can 404 without a second read).
export async function suspendOrganization(db: AnyDb, orgId: string, reason: string | null): Promise<boolean> {
  const updated = await db
    .update(organizations)
    .set({ suspendedAt: new Date(), suspendedReason: reason })
    .where(eq(organizations.id, orgId))
    .returning({ id: organizations.id });
  return updated.length > 0;
}

export async function unsuspendOrganization(db: AnyDb, orgId: string): Promise<boolean> {
  const updated = await db
    .update(organizations)
    .set({ suspendedAt: null, suspendedReason: null })
    .where(eq(organizations.id, orgId))
    .returning({ id: organizations.id });
  return updated.length > 0;
}

// Admin fee override (ADR-002): set/clear the org's platform-fee config. Pass null for a field to
// fall back to the platform default; the order path resolves event → org → default (INV-5).
export async function setOrgFeeOverride(
  db: AnyDb,
  orgId: string,
  fee: { feeBps: number | null; feeFlatCents: number | null },
): Promise<boolean> {
  const updated = await db
    .update(organizations)
    .set({ feeBps: fee.feeBps, feeFlatCents: fee.feeFlatCents })
    .where(eq(organizations.id, orgId))
    .returning({ id: organizations.id });
  return updated.length > 0;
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
