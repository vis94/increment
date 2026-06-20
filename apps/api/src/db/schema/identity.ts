import {
  pgTable,
  uuid,
  text,
  integer,
  boolean,
  date,
  timestamp,
  uniqueIndex,
  index,
  primaryKey,
} from 'drizzle-orm/pg-core';
import { timestamps } from './_helpers';
import { userStatus, roleScope, invitationStatus, gender } from './enums';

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
    phone: text('phone'), // E.164; SMS, day-of contact, fraud signal
    // Attendee demographics (self-reported, captured at signup; NULL ⇒ not yet provided). Used for
    // event-attendance analytics + targeted marketing. DOB (not age) so age-at-event is exact and
    // never goes stale; it also enables age-gating for 21+/18+ events.
    dateOfBirth: date('date_of_birth'),
    gender: gender('gender'),
    // Marketing consent (CAN-SPAM / GDPR). Transactional mail (tickets/receipts) does NOT depend
    // on this; only promotional sends do. consentAt records when consent was captured/changed.
    marketingConsent: boolean('marketing_consent').notNull().default(false),
    marketingConsentAt: timestamp('marketing_consent_at', { withTimezone: true }),
    // GDPR/CCPA erasure (Phase 6). A user with orders can't be hard-deleted (FK + financial
    // record-keeping), so a DSAR delete sets anonymizedAt and scrubs PII columns in place;
    // deletedAt is a soft-delete marker. Orders/tickets remain for the books, de-identified.
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    anonymizedAt: timestamp('anonymized_at', { withTimezone: true }),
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
    // KYC form submitted (Phase 5). Distinguishes "never onboarded" from "submitted, pending
    // Stripe review" from "cleared" (charges_enabled) — drives the organizer onboarding UI.
    connectDetailsSubmitted: boolean('connect_details_submitted').notNull().default(false),
    // Platform fee config (ADR-002). NULL ⇒ fall back to the platform default. Fee is
    // resolved server-side per order (INV-5), cascading event → org → platform default,
    // so it's adjustable per customer with no code change (config, not code).
    feeBps: integer('fee_bps'), // basis points of face value (e.g. 500 = 5%)
    feeFlatCents: integer('fee_flat_cents'), // flat add-on per ticket
    // Platform-admin suspension (Phase 6, ADR-012). A suspended org may not publish events or
    // take new orders (gated in catalog + ordering); existing tickets remain valid. NULL ⇒ active.
    // The action is audit-logged (INV-9); reason is the admin's note for the trail.
    suspendedAt: timestamp('suspended_at', { withTimezone: true }),
    suspendedReason: text('suspended_reason'),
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

// An invitation to join an organization with a given role. Powers two flows:
//  • staff onboarding — an org.owner invites employees (marketers, door staff, …);
//  • admin-initiated organizer onboarding (ADR-012) — a platform.admin creates the org and
//    invites its owner. Either way the invitee logs in via Clerk and the token binds their
//    identity to an org membership; KYC is still completed by the owner (no admin bypass).
export const organizationInvitations = pgTable(
  'organization_invitations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    email: text('email').notNull(), // normalized; the invitee claims by logging in with this email
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id),
    token: text('token').notNull(), // opaque, single-use claim token (emailed)
    status: invitationStatus('status').notNull().default('PENDING'),
    invitedByUserId: uuid('invited_by_user_id').references(() => users.id), // NULL ⇒ system/admin
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    acceptedByUserId: uuid('accepted_by_user_id').references(() => users.id),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('org_invitations_token_uq').on(t.token),
    index('org_invitations_org_idx').on(t.organizationId),
    index('org_invitations_email_idx').on(t.email),
  ],
);
