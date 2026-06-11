import { pgTable, uuid, text, integer, boolean, uniqueIndex, index, primaryKey } from 'drizzle-orm/pg-core';
import { timestamps } from './_helpers';
import { userStatus, roleScope } from './enums';

// ─── Identity & Orgs context (§4.1, §4.2) ───────────────────────────────────
// Tenancy + authorization live here. Clerk handles authN only (ADR-008); this is
// our source of truth for users, organizations, memberships, and RBAC.

// A person. Buyers and organizer-members are both `users`.
// status GUEST ⇔ externalAuthId IS NULL (guest checkout, §4.2); REGISTERED once
// linked to a Clerk identity. Email is the buyer anchor and is stored normalized.
export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    email: text('email').notNull(), // normalized (lowercased, trimmed) before insert
    externalAuthId: text('external_auth_id'), // Clerk identity; NULL ⇒ GUEST
    status: userStatus('status').notNull().default('GUEST'),
    name: text('name'),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('users_email_uq').on(t.email),
    uniqueIndex('users_external_auth_id_uq').on(t.externalAuthId),
  ],
);

// A tenant. NOT sourced from Clerk Organizations (HR-7) — this is our own model.
export const organizations = pgTable(
  'organizations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    // Stripe Connect (ADR-002). Set during onboarding (Phase 5 KYC); destination charges
    // route here. charges_enabled gates whether this org may sell (gated in Phase 5).
    stripeAccountId: text('stripe_account_id'),
    chargesEnabled: boolean('charges_enabled').notNull().default(false),
    payoutsEnabled: boolean('payouts_enabled').notNull().default(false),
    // Platform fee config (ADR-002). NULL ⇒ fall back to the platform default. Fee is
    // resolved server-side per order (INV-5), cascading event → org → platform default,
    // so it's adjustable per customer with no code change (config, not code).
    feeBps: integer('fee_bps'), // basis points of face value (e.g. 500 = 5%)
    feeFlatCents: integer('fee_flat_cents'), // flat add-on per ticket
    ...timestamps,
  },
  (t) => [uniqueIndex('organizations_slug_uq').on(t.slug)],
);

// A named bundle of permissions — data, not code (ADR-007). scope distinguishes
// org-level roles (e.g. 'org.owner') from platform roles ('platform.admin').
export const roles = pgTable(
  'roles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    key: text('key').notNull(), // e.g. 'org.owner', 'platform.admin'
    name: text('name').notNull(),
    scope: roleScope('scope').notNull(),
    ...timestamps,
  },
  (t) => [uniqueIndex('roles_key_uq').on(t.key)],
);

// role → permission mapping. permissionKey references the code permission catalog
// (typed constants, §4.1). Adding an organizer tier = inserting rows here (INV-6).
export const rolePermissions = pgTable(
  'role_permissions',
  {
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
    permissionKey: text('permission_key').notNull(), // e.g. 'event:publish', 'ticket:scan'
  },
  (t) => [primaryKey({ columns: [t.roleId, t.permissionKey] })],
);

// A user's role WITHIN one organization. The join that makes "organizer" a scoped
// membership, not a flat role — a user may belong to many orgs with different roles.
export const organizationMemberships = pgTable(
  'organization_memberships',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('org_memberships_user_org_uq').on(t.userId, t.organizationId),
    index('org_memberships_org_idx').on(t.organizationId),
  ],
);
