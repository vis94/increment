import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { createTestDb } from '../../db/test-db';
import { organizations, users } from '../../db/schema/identity';
import { events } from '../../db/schema/catalog';
import { AuthGuard } from './auth.guard';
import { can } from './principal';
import { issueScanToken, revokeScanToken } from './scan-token.service';
import type { IdentityProvider } from './identity-provider';
import type { Db as AppDb } from '../../db/client';

type Db = Awaited<ReturnType<typeof createTestDb>>['db'];

// The scan-token branch never calls the identity provider, so a stub is fine. The PGlite test db
// stands in for the node-pg Db the guard expects (same Drizzle API surface).
const stubIdp = {} as IdentityProvider;
const newGuard = (db: Db) => new AuthGuard(stubIdp, db as unknown as AppDb);

function ctx(headers: Record<string, string>): { context: ExecutionContext; req: Record<string, unknown> } {
  const req: Record<string, unknown> = { headers };
  const context = { switchToHttp: () => ({ getRequest: () => req }) } as unknown as ExecutionContext;
  return { context, req };
}

async function seed(db: Db) {
  const [org] = await db.insert(organizations).values({ name: 'Acme', slug: 'acme' }).returning({ id: organizations.id });
  const [other] = await db.insert(organizations).values({ name: 'Other', slug: 'other' }).returning({ id: organizations.id });
  const [user] = await db.insert(users).values({ email: 'o@e.com', status: 'REGISTERED' }).returning({ id: users.id });
  const [event] = await db
    .insert(events)
    .values({ organizationId: org.id, title: 'Show', slug: 'show', currency: 'USD', status: 'PUBLISHED' })
    .returning({ id: events.id });
  return { orgId: org.id, otherOrgId: other.id, userId: user.id, eventId: event.id };
}

test('AuthGuard resolves a scan token into a ticket:scan-ONLY principal for its org', async () => {
  const { db } = await createTestDb();
  const { orgId, otherOrgId, userId, eventId } = await seed(db);
  const { token } = await issueScanToken(db, { organizationId: orgId, eventId, createdByUserId: userId });

  const guard = newGuard(db);
  const { context, req } = ctx({ authorization: `Bearer ${token}` });
  assert.equal(await guard.canActivate(context), true);

  const principal = req.principal as Parameters<typeof can>[0];
  // Grants ticket:scan in its own org…
  assert.equal(can(principal, 'ticket:scan', orgId), true);
  // …but NOT other permissions (so a scan token can't mint more tokens — org:manage_members)…
  assert.equal(can(principal, 'org:manage_members', orgId), false);
  // …and NOT ticket:scan in a different tenant.
  assert.equal(can(principal, 'ticket:scan', otherOrgId), false);
  assert.equal(principal.isPlatformAdmin, false);
  // The event scope is attached for the controller to check against the route.
  assert.equal((req.scanToken as { eventId: string }).eventId, eventId);
});

test('AuthGuard rejects an invalid or revoked scan token (401)', async () => {
  const { db } = await createTestDb();
  const { orgId, userId, eventId } = await seed(db);
  const guard = newGuard(db);

  await assert.rejects(
    () => guard.canActivate(ctx({ authorization: 'Bearer scan_deadbeef' }).context),
    UnauthorizedException,
  );

  const { id, token } = await issueScanToken(db, { organizationId: orgId, eventId, createdByUserId: userId });
  await revokeScanToken(db, { id, organizationId: orgId });
  await assert.rejects(() => guard.canActivate(ctx({ authorization: `Bearer ${token}` }).context), UnauthorizedException);
});

test('AuthGuard lets anonymous (no Authorization header) pass through', async () => {
  const { db } = await createTestDb();
  const guard = newGuard(db);
  const { context, req } = ctx({});
  assert.equal(await guard.canActivate(context), true);
  assert.equal(req.principal, undefined);
});
