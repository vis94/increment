import { randomBytes } from 'node:crypto';
import { and, desc, eq, ilike, inArray, isNull, or } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import {
  organizationInvitations,
  organizationMemberships,
  organizations,
  roles,
  users,
} from '../../db/schema/identity';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../shared/errors';
import { recordAudit } from '../../shared/audit';
import { normalizeEmail } from './email';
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

// Admin reset of a stuck Connect account (Phase 6). Clears the account binding + capability flags
// so the org can re-onboard fresh (setConnectAccountId is otherwise set-once). The caller
// (ConnectService) must first confirm the account holds no balance — we never orphan funds.
export async function resetConnectAccount(db: AnyDb, orgId: string): Promise<boolean> {
  const updated = await db
    .update(organizations)
    .set({
      stripeAccountId: null,
      chargesEnabled: false,
      payoutsEnabled: false,
      connectDetailsSubmitted: false,
    })
    .where(eq(organizations.id, orgId))
    .returning({ id: organizations.id });
  return updated.length > 0;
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

// Accepted team members of an org (the counterpart to listInvitations, which only shows PENDING
// invites). Org-scoped (INV-3); the controller gates it on org:manage_members. Returns the role
// KEY so the UI labels it without leaking permission internals (INV-6).
export interface OrgMember {
  userId: string;
  email: string;
  name: string | null;
  roleKey: string;
  joinedAt: string | null;
}

export async function listOrgMembers(db: AnyDb, orgId: string): Promise<OrgMember[]> {
  const rows = await db
    .select({
      userId: organizationMemberships.userId,
      email: users.email,
      name: users.name,
      roleKey: roles.key,
      joinedAt: organizationMemberships.createdAt,
    })
    .from(organizationMemberships)
    .innerJoin(users, eq(users.id, organizationMemberships.userId))
    .innerJoin(roles, eq(roles.id, organizationMemberships.roleId))
    .where(eq(organizationMemberships.organizationId, orgId));

  return rows.map((r) => ({
    userId: r.userId,
    email: r.email,
    name: r.name,
    roleKey: r.roleKey,
    joinedAt: r.joinedAt ? new Date(r.joinedAt).toISOString() : null,
  }));
}

// Identity read seam for the support surface (HR-2). Person-level reads (PII) — gated by a support
// permission at the controller and audit-logged by the caller.
export interface SupportUser {
  id: string;
  email: string;
  name: string | null;
  phone: string | null;
  status: string;
  createdAt: Date;
}

const toSupportUser = (u: typeof users.$inferSelect): SupportUser => ({
  id: u.id,
  email: u.email,
  name: u.name,
  phone: u.phone,
  status: u.status,
  createdAt: u.createdAt,
});

export async function getUserById(db: AnyDb, id: string): Promise<SupportUser | null> {
  const [u] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  return u ? toSupportUser(u) : null;
}

export async function findUserByEmail(db: AnyDb, rawEmail: string): Promise<SupportUser | null> {
  const [u] = await db.select().from(users).where(eq(users.email, normalizeEmail(rawEmail))).limit(1);
  return u ? toSupportUser(u) : null;
}

// GDPR/CCPA erasure (Phase 6, ADR-012). A user with orders can't be hard-deleted (FK + financial
// record-keeping), so we anonymize in place: scrub PII columns, unlink the external identity, and
// mark anonymizedAt/deletedAt. Orders/tickets remain for the books, de-identified by this user id.
// Email is set to a unique tombstone so the unique index holds and no real address lingers.
export async function anonymizeUser(db: AnyDb, userId: string): Promise<boolean> {
  const updated = await db
    .update(users)
    .set({
      email: `anonymized+${userId}@deleted.invalid`,
      name: null,
      phone: null,
      dateOfBirth: null,
      gender: null,
      externalAuthId: null,
      marketingConsent: false,
      anonymizedAt: new Date(),
      deletedAt: new Date(),
    })
    .where(eq(users.id, userId))
    .returning({ id: users.id });
  return updated.length > 0;
}

// ── Attendee profile / preference center (Phase 6, §4.2) ─────────────────────────────────────
// The registered attendee's own profile + marketing preference. The global marketingConsent flag
// here is the account-level preference (consent at signup/profile, deferred to Phase 6); per-org
// marketing consent (HR-9) is the separate append-only log captured by the post-purchase nudge.
export const GENDERS = ['FEMALE', 'MALE', 'NONBINARY', 'OTHER', 'PREFER_NOT_TO_SAY'] as const;
export type Gender = (typeof GENDERS)[number];

export interface UserProfile {
  userId: string;
  email: string;
  name: string | null;
  phone: string | null;
  dateOfBirth: string | null; // YYYY-MM-DD
  gender: Gender | null;
  marketingConsent: boolean;
}

export async function getProfile(db: AnyDb, userId: string): Promise<UserProfile | null> {
  const [u] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  return u
    ? {
        userId: u.id,
        email: u.email,
        name: u.name,
        phone: u.phone,
        dateOfBirth: u.dateOfBirth,
        gender: u.gender,
        marketingConsent: u.marketingConsent,
      }
    : null;
}

// Validate a self-reported date of birth: a real calendar date, not in the future, and within a
// sane human range (13–120). Returns the normalized YYYY-MM-DD, or throws.
function normalizeDob(raw: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (!m) throw new ValidationError('dateOfBirth must be YYYY-MM-DD');
  const d = new Date(`${raw}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) throw new ValidationError('dateOfBirth is not a valid date');
  const now = new Date();
  if (d.getTime() > now.getTime()) throw new ValidationError('dateOfBirth cannot be in the future');
  const age = (now.getTime() - d.getTime()) / (365.25 * 24 * 3600 * 1000);
  if (age > 120) throw new ValidationError('dateOfBirth is out of range');
  if (age < 13) throw new ValidationError('you must be at least 13 to create an account');
  return `${m[1]}-${m[2]}-${m[3]}`;
}

export async function updateProfile(
  db: AnyDb,
  userId: string,
  patch: {
    name?: string | null;
    phone?: string | null;
    dateOfBirth?: string | null;
    gender?: string | null;
    marketingConsent?: boolean;
  },
): Promise<UserProfile> {
  const set: Record<string, unknown> = {};
  if (patch.name !== undefined) set.name = patch.name;
  if (patch.phone !== undefined) set.phone = patch.phone;
  if (patch.dateOfBirth !== undefined) {
    set.dateOfBirth = patch.dateOfBirth ? normalizeDob(patch.dateOfBirth) : null;
  }
  if (patch.gender !== undefined) {
    if (patch.gender !== null && !GENDERS.includes(patch.gender as Gender)) {
      throw new ValidationError('invalid gender');
    }
    set.gender = patch.gender;
  }
  if (patch.marketingConsent !== undefined) {
    set.marketingConsent = patch.marketingConsent;
    set.marketingConsentAt = new Date();
  }
  if (Object.keys(set).length) await db.update(users).set(set).where(eq(users.id, userId));
  const profile = await getProfile(db, userId);
  if (!profile) throw new NotFoundError('user');
  return profile;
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

// Admin-initiated onboarding (ADR-012): create an org with NO owner yet — the owner is invited
// separately and binds their identity on claim. KYC is still completed by that owner (no bypass).
export async function createOrganization(
  db: AnyDb,
  params: { name: string; slug: string },
): Promise<{ id: string; name: string; slug: string }> {
  const existing = await db
    .select({ id: organizations.id })
    .from(organizations)
    .where(eq(organizations.slug, params.slug))
    .limit(1);
  if (existing.length) throw new ConflictError(`slug "${params.slug}" is taken`);
  const [org] = await db
    .insert(organizations)
    .values({ name: params.name, slug: params.slug })
    .returning({ id: organizations.id, name: organizations.name, slug: organizations.slug });
  return org;
}

// ── Organization invitations (Phase 6 team management + admin onboarding) ────────────────────
// A token-based claim flow: an org.owner (or platform admin) invites an email to a role; the
// invitee logs in via Clerk with that email and claims it, binding their identity to a membership
// — the same convergent claim/merge model as buyer accounts (§4.2, INV-7). Tokens are single-use,
// time-boxed, and email-bound (the claimer's authenticated email must match the invite).

const INVITE_TOKEN_PREFIX = 'invite_';

export interface OrgInvitationView {
  id: string;
  organizationId: string;
  email: string;
  roleKey: string;
  status: string;
  invitedByUserId: string | null;
  expiresAt: Date;
  acceptedAt: Date | null;
  createdAt: Date;
}

async function resolveOrgRole(db: AnyDb, roleKey: string): Promise<{ id: string; key: string }> {
  const [role] = await db
    .select({ id: roles.id, key: roles.key, scope: roles.scope })
    .from(roles)
    .where(eq(roles.key, roleKey))
    .limit(1);
  if (!role || role.scope !== 'ORG') throw new ValidationError(`unknown org role "${roleKey}"`);
  return { id: role.id, key: role.key };
}

// Create a PENDING invitation and return the raw single-use token (for the claim link). Caller is
// responsible for enqueuing the email + audit inside the same transaction (pass the tx as `db`).
export async function createInvitationRow(
  db: AnyDb,
  params: {
    organizationId: string;
    email: string;
    roleKey: string;
    invitedByUserId: string | null;
    expiresAt: Date;
  },
): Promise<{ id: string; token: string; email: string; roleId: string }> {
  const role = await resolveOrgRole(db, params.roleKey);
  const email = normalizeEmail(params.email);
  const token = INVITE_TOKEN_PREFIX + randomBytes(32).toString('base64url');
  const [row] = await db
    .insert(organizationInvitations)
    .values({
      organizationId: params.organizationId,
      email,
      roleId: role.id,
      token,
      invitedByUserId: params.invitedByUserId,
      expiresAt: params.expiresAt,
    })
    .returning({ id: organizationInvitations.id });
  return { id: row.id, token, email, roleId: role.id };
}

export async function listInvitations(
  db: AnyDb,
  organizationId: string,
): Promise<OrgInvitationView[]> {
  const rows = await db
    .select({
      id: organizationInvitations.id,
      organizationId: organizationInvitations.organizationId,
      email: organizationInvitations.email,
      roleKey: roles.key,
      status: organizationInvitations.status,
      invitedByUserId: organizationInvitations.invitedByUserId,
      expiresAt: organizationInvitations.expiresAt,
      acceptedAt: organizationInvitations.acceptedAt,
      createdAt: organizationInvitations.createdAt,
    })
    .from(organizationInvitations)
    .innerJoin(roles, eq(roles.id, organizationInvitations.roleId))
    .where(eq(organizationInvitations.organizationId, organizationId))
    .orderBy(desc(organizationInvitations.createdAt))
    .limit(200);
  return rows;
}

// Revoke a still-PENDING invitation. Returns false if it isn't found in this org or isn't pending.
export async function revokeInvitation(
  db: AnyDb,
  organizationId: string,
  invitationId: string,
): Promise<boolean> {
  const updated = await db
    .update(organizationInvitations)
    .set({ status: 'REVOKED' })
    .where(
      and(
        eq(organizationInvitations.id, invitationId),
        eq(organizationInvitations.organizationId, organizationId),
        eq(organizationInvitations.status, 'PENDING'),
      ),
    )
    .returning({ id: organizationInvitations.id });
  return updated.length > 0;
}

export interface AcceptInvitationResult {
  organizationId: string;
  roleKey: string;
  alreadyMember: boolean;
}

// Claim an invitation. Authorization is the token itself + an email match: the authenticated user
// must be logged in with the invited email (prevents forwarding a token to another account). Binds
// a membership (idempotent on user+org) and marks the invite ACCEPTED, audit-logged (INV-9), all
// in one transaction.
export async function acceptInvitation(
  db: AnyDb,
  params: { token: string; userId: string; userEmail: string },
): Promise<AcceptInvitationResult> {
  // Validate first (outside a transaction) so that marking an EXPIRED invite persists even though
  // the claim then fails — a throw inside the tx would roll the EXPIRED write back.
  const [inv] = await db
    .select({
      id: organizationInvitations.id,
      organizationId: organizationInvitations.organizationId,
      email: organizationInvitations.email,
      roleId: organizationInvitations.roleId,
      roleKey: roles.key,
      status: organizationInvitations.status,
      expiresAt: organizationInvitations.expiresAt,
    })
    .from(organizationInvitations)
    .innerJoin(roles, eq(roles.id, organizationInvitations.roleId))
    .where(eq(organizationInvitations.token, params.token))
    .limit(1);
  if (!inv) throw new NotFoundError('invitation');
  if (inv.status === 'ACCEPTED') throw new ConflictError('invitation already accepted');
  if (inv.status === 'REVOKED') throw new ConflictError('invitation revoked');
  if (inv.status === 'EXPIRED' || inv.expiresAt.getTime() <= Date.now()) {
    if (inv.status !== 'EXPIRED') {
      await db
        .update(organizationInvitations)
        .set({ status: 'EXPIRED' })
        .where(eq(organizationInvitations.id, inv.id));
    }
    throw new ConflictError('invitation expired');
  }
  if (normalizeEmail(params.userEmail) !== inv.email) {
    throw new ForbiddenError('this invitation was sent to a different email');
  }

  return db.transaction(async (tx) => {
    // Re-check status inside the tx to close the read→write race (a concurrent accept/revoke).
    const [fresh] = await tx
      .select({ status: organizationInvitations.status })
      .from(organizationInvitations)
      .where(eq(organizationInvitations.id, inv.id))
      .limit(1);
    if (!fresh || fresh.status !== 'PENDING') throw new ConflictError('invitation is no longer pending');

    // Bind the membership. If the user is already a member of this org, keep their existing role
    // (don't silently change it) — the accept is idempotent and reports alreadyMember.
    const inserted = await tx
      .insert(organizationMemberships)
      .values({ userId: params.userId, organizationId: inv.organizationId, roleId: inv.roleId })
      .onConflictDoNothing({
        target: [organizationMemberships.userId, organizationMemberships.organizationId],
      })
      .returning({ id: organizationMemberships.id });

    await tx
      .update(organizationInvitations)
      .set({ status: 'ACCEPTED', acceptedAt: new Date(), acceptedByUserId: params.userId })
      .where(eq(organizationInvitations.id, inv.id));

    await recordAudit(tx, {
      action: 'org.invitation.accept',
      actorUserId: params.userId,
      actorType: 'USER',
      targetType: 'organization',
      targetId: inv.organizationId,
      organizationId: inv.organizationId,
      metadata: { invitationId: inv.id, roleKey: inv.roleKey, alreadyMember: inserted.length === 0 },
    });

    return {
      organizationId: inv.organizationId,
      roleKey: inv.roleKey,
      alreadyMember: inserted.length === 0,
    };
  });
}
