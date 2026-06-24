import 'reflect-metadata';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { Reflector } from '@nestjs/core';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { createTestDb } from '../../db/test-db';
import { organizationMemberships, organizations, roles } from '../../db/schema/identity';
import { ensureRolesSeeded } from './seed-roles';
import {
  resolveUserFromIdentity,
  findOrCreateGuestByEmail,
} from './identity.service';
import { createOrganizationWithOwner } from './org.service';
import { buildPrincipal } from './authz.service';
import { can } from './principal';
import { PERMISSIONS } from './permissions';
import { ROLE } from './roles';
import { PermissionsGuard } from './permissions.guard';
import { PERMISSIONS_KEY } from './require-permissions.decorator';

async function freshDb() {
  const { db } = await createTestDb();
  await ensureRolesSeeded(db);
  return db;
}

test('org owner gets scoped permissions; cross-tenant is denied (INV-3/INV-6)', async () => {
  const db = await freshDb();
  const user = await resolveUserFromIdentity(db, {
    externalAuthId: 'clerk_owner',
    email: 'owner@example.com',
    name: 'Owner',
  });
  assert.equal(user.status, 'REGISTERED');

  const org = await createOrganizationWithOwner(db, {
    name: 'Acme Events',
    slug: 'acme',
    ownerUserId: user.id,
  });

  const principal = await buildPrincipal(db, { id: user.id, email: user.email });

  assert.equal(can(principal, PERMISSIONS.EVENT_PUBLISH, org.id), true);
  assert.equal(can(principal, PERMISSIONS.EVENT_PUBLISH, 'other-org-id'), false); // INV-3
  assert.equal(can(principal, PERMISSIONS.EVENT_PUBLISH), false); // org-scoped needs an org
});

test('GUEST is claimed/merged on registration, history preserved (INV-7)', async () => {
  const db = await freshDb();

  const guest = await findOrCreateGuestByEmail(db, 'Buyer@Example.com');
  assert.equal(guest.status, 'GUEST');
  assert.equal(guest.externalAuthId, null);

  // Same email registers via the auth provider → claim the SAME row (no duplicate).
  const claimed = await resolveUserFromIdentity(db, {
    externalAuthId: 'clerk_buyer',
    email: 'buyer@example.com', // normalization matches the guest's email
  });
  assert.equal(claimed.id, guest.id, 'same user row — FK history (orders/tickets) preserved');
  assert.equal(claimed.status, 'REGISTERED');
  assert.equal(claimed.externalAuthId, 'clerk_buyer');

  // Idempotent on repeat logins.
  const again = await resolveUserFromIdentity(db, {
    externalAuthId: 'clerk_buyer',
    email: 'buyer@example.com',
  });
  assert.equal(again.id, guest.id);
});

test('platform admin bypasses org scoping; synthetic org not exposed', async () => {
  const db = await freshDb();
  const admin = await resolveUserFromIdentity(db, {
    externalAuthId: 'clerk_admin',
    email: 'admin@platform.test',
  });
  const [platformOrg] = await db
    .insert(organizations)
    .values({ name: 'Platform', slug: 'platform' })
    .returning({ id: organizations.id });
  const [adminRole] = await db.select().from(roles).where(eq(roles.key, ROLE.PLATFORM_ADMIN)).limit(1);
  await db
    .insert(organizationMemberships)
    .values({ userId: admin.id, organizationId: platformOrg.id, roleId: adminRole.id });

  const principal = await buildPrincipal(db, { id: admin.id, email: admin.email });
  assert.equal(principal.isPlatformAdmin, true);
  assert.equal(can(principal, PERMISSIONS.TICKET_SCAN, 'any-org'), true); // bypass
  assert.deepEqual(principal.memberships, {}); // synthetic platform org hidden
});

// ── PermissionsGuard unit tests (auth + tenant enforcement at the HTTP boundary) ──

function makeCtx(opts: {
  principal?: unknown;
  params?: Record<string, string>;
  required?: string[];
}) {
  const handler = () => undefined;
  if (opts.required) Reflect.defineMetadata(PERMISSIONS_KEY, opts.required, handler);
  return {
    switchToHttp: () => ({ getRequest: () => ({ principal: opts.principal, params: opts.params ?? {} }) }),
    getHandler: () => handler,
    getClass: () => class {},
  } as never;
}

const guard = new PermissionsGuard(new Reflector());
const ownerPrincipal = {
  userId: 'u1',
  email: 'o@e.com',
  isPlatformAdmin: false,
  platformPermissions: [],
  memberships: { orgA: [PERMISSIONS.EVENT_VIEW, PERMISSIONS.ORDER_VIEW] },
  mfaEnabled: false,
};

test('guard: public route (no required perms) passes even anonymous', () => {
  assert.equal(guard.canActivate(makeCtx({})), true);
});

test('guard: required perms + no principal → 401', () => {
  assert.throws(
    () => guard.canActivate(makeCtx({ required: [PERMISSIONS.ORDER_VIEW], params: { orgId: 'orgA' } })),
    UnauthorizedException,
  );
});

test('guard: principal with permission in the route org → allowed', () => {
  assert.equal(
    guard.canActivate(
      makeCtx({ principal: ownerPrincipal, required: [PERMISSIONS.ORDER_VIEW], params: { orgId: 'orgA' } }),
    ),
    true,
  );
});

test('guard: same principal, different org in route → 403 (cross-tenant, INV-3)', () => {
  assert.throws(
    () =>
      guard.canActivate(
        makeCtx({ principal: ownerPrincipal, required: [PERMISSIONS.ORDER_VIEW], params: { orgId: 'orgB' } }),
      ),
    ForbiddenException,
  );
});

test('guard: principal lacking the permission → 403', () => {
  assert.throws(
    () =>
      guard.canActivate(
        makeCtx({ principal: ownerPrincipal, required: [PERMISSIONS.PAYOUT_VIEW], params: { orgId: 'orgA' } }),
      ),
    ForbiddenException,
  );
});

// ── MFA enforcement (9.6) ──
// A principal that HOLDS a sensitive permission in the org but has no 2FA.
const noMfaOrganizer = {
  userId: 'u2',
  email: 'org@e.com',
  isPlatformAdmin: false,
  platformPermissions: [],
  memberships: { orgA: [PERMISSIONS.REFUND_ISSUE, PERMISSIONS.ORDER_VIEW] },
  mfaEnabled: false,
};

function withMfaEnforced(fn: () => void) {
  process.env.MFA_ENFORCEMENT = 'on';
  try {
    fn();
  } finally {
    delete process.env.MFA_ENFORCEMENT;
  }
}

test('guard: MFA enforced + sensitive permission + no 2FA → 403 mfa_required', () => {
  withMfaEnforced(() => {
    assert.throws(
      () =>
        guard.canActivate(
          makeCtx({ principal: noMfaOrganizer, required: [PERMISSIONS.REFUND_ISSUE], params: { orgId: 'orgA' } }),
        ),
      (e: unknown) => e instanceof ForbiddenException && (e.getResponse() as { message?: string }).message === 'mfa_required',
    );
  });
});

test('guard: MFA enforced + sensitive permission + 2FA present → allowed', () => {
  withMfaEnforced(() => {
    const withMfa = { ...noMfaOrganizer, mfaEnabled: true };
    assert.equal(
      guard.canActivate(makeCtx({ principal: withMfa, required: [PERMISSIONS.REFUND_ISSUE], params: { orgId: 'orgA' } })),
      true,
    );
  });
});

test('guard: MFA enforced but the permission is exempt (read-only) → allowed without 2FA', () => {
  withMfaEnforced(() => {
    assert.equal(
      guard.canActivate(makeCtx({ principal: noMfaOrganizer, required: [PERMISSIONS.ORDER_VIEW], params: { orgId: 'orgA' } })),
      true,
    );
  });
});

test('guard: MFA NOT enforced → sensitive action allowed even without 2FA', () => {
  assert.equal(
    guard.canActivate(makeCtx({ principal: noMfaOrganizer, required: [PERMISSIONS.REFUND_ISSUE], params: { orgId: 'orgA' } })),
    true,
  );
});

test('guard: a platform admin without 2FA is STILL gated (the highest-risk account, INV-9)', () => {
  // isPlatformAdmin bypasses can(), but the MFA gate runs after authorization — so the admin is
  // not exempt from 2FA on sensitive actions.
  const adminNoMfa = {
    userId: 'a1',
    email: 'admin@e.com',
    isPlatformAdmin: true,
    platformPermissions: [],
    memberships: {},
    mfaEnabled: false,
  };
  withMfaEnforced(() => {
    assert.throws(
      () => guard.canActivate(makeCtx({ principal: adminNoMfa, required: [PERMISSIONS.ORG_SUSPEND] })),
      (e: unknown) => e instanceof ForbiddenException && (e.getResponse() as { message?: string }).message === 'mfa_required',
    );
  });
});
