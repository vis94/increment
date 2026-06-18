import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../../db/test-db';
import { organizationMemberships, organizations, roles, users } from '../../db/schema/identity';
import { auditLog } from '../../db/schema/audit';
import { ensureRolesSeeded } from './seed-roles';
import {
  ImpersonationService,
  isImpersonationToken,
  verifyImpersonationToken,
} from './impersonation.service';
import { SupportService } from '../support/support.service';
import { OrderReportingService } from '../ordering/reporting.service';
import { OrderRefundService } from '../ordering/refund.service';
import { RefundService as SettlementRefundService } from '../settlement/refund.service';
import { FakeSettlementProvider } from '../settlement/fake-settlement.provider';
import { AuthGuard } from './auth.guard';
import { PERMISSIONS } from './permissions';
import { ROLE } from './roles';
import { can } from './principal';

type Db = Awaited<ReturnType<typeof createTestDb>>['db'];

const supportSvc = (db: Db) =>
  new SupportService(
    db,
    new OrderReportingService(db, new SettlementRefundService(db, new FakeSettlementProvider())),
    new OrderRefundService(db, new SettlementRefundService(db, new FakeSettlementProvider())),
    new ImpersonationService(db),
  );

test('mint → verify round-trips claims; tampered and expired tokens are rejected', async () => {
  const { db } = await createTestDb();
  const [target] = await db.insert(users).values({ email: 'buyer@x.test', status: 'REGISTERED' }).returning({ id: users.id });

  const { token } = await new ImpersonationService(db).mint({ targetUserId: target.id, supportUserId: 'agent-1' });
  assert.ok(isImpersonationToken(token));
  const claims = verifyImpersonationToken(token);
  assert.equal(claims?.targetUserId, target.id);
  assert.equal(claims?.supportUserId, 'agent-1');

  // Tampered signature → null.
  assert.equal(verifyImpersonationToken(token.slice(0, -2) + 'xy'), null);
  // Tampered payload → signature mismatch → null.
  const [pfx, rest] = [token.slice(0, 4), token.slice(4)];
  const [b64, sig] = rest.split('.');
  const forged = Buffer.from(JSON.stringify({ sub: 'someone-else', act: 'agent-1', exp: 9999999999 })).toString('base64url');
  assert.equal(verifyImpersonationToken(`${pfx}${forged}.${sig}`), null);
  void b64;

  // Expired token → null.
  const { token: expired } = await new ImpersonationService(db).mint({ targetUserId: target.id, supportUserId: 'agent-1', ttlSeconds: -1 });
  assert.equal(verifyImpersonationToken(expired), null);
});

test('mint rejects an unknown target', async () => {
  const { db } = await createTestDb();
  await assert.rejects(
    () => new ImpersonationService(db).mint({ targetUserId: '00000000-0000-0000-0000-000000000000', supportUserId: 'a' }),
    /not found/i,
  );
});

test('AuthGuard resolves an impersonation token to the TARGET principal, tagged with the agent', async () => {
  const { db } = await createTestDb();
  await ensureRolesSeeded(db);
  // Target is an org owner — impersonating them should grant THEIR org powers, not support powers.
  const [org] = await db.insert(organizations).values({ name: 'Acme', slug: 'acme' }).returning({ id: organizations.id });
  const [owner] = await db.insert(users).values({ email: 'owner@acme.test', status: 'REGISTERED' }).returning({ id: users.id });
  const [ownerRole] = await db.select().from(roles).where(eq(roles.key, ROLE.ORG_OWNER)).limit(1);
  await db.insert(organizationMemberships).values({ userId: owner.id, organizationId: org.id, roleId: ownerRole.id });

  const { token } = await new ImpersonationService(db).mint({ targetUserId: owner.id, supportUserId: 'agent-7' });

  // Drive the real AuthGuard with a Bearer impersonation token (no Clerk needed for this path).
  const guard = new AuthGuard({ verifySession: async () => { throw new Error('should not be called'); } } as never, db as never);
  const req: any = { headers: { authorization: `Bearer ${token}` } };
  const ok = await guard.canActivate({ switchToHttp: () => ({ getRequest: () => req }) } as never);
  assert.equal(ok, true);

  assert.equal(req.principal.userId, owner.id, 'principal is the target');
  assert.equal(req.principal.impersonatorUserId, 'agent-7', 'acting agent recorded');
  assert.equal(req.principal.isPlatformAdmin, false);
  assert.equal(can(req.principal, PERMISSIONS.EVENT_PUBLISH, org.id), true, 'inherits the target’s org powers');
  assert.equal(can(req.principal, PERMISSIONS.SUPPORT_IMPERSONATE), false, 'no support powers leak in');
});

test('startImpersonation audits the grant (INV-9)', async () => {
  const { db } = await createTestDb();
  const [target] = await db.insert(users).values({ email: 'buyer@x.test', status: 'REGISTERED' }).returning({ id: users.id });
  const [agent] = await db.insert(users).values({ email: 'agent@platform.test', status: 'REGISTERED' }).returning({ id: users.id });

  const grant = await supportSvc(db).startImpersonation({ targetUserId: target.id, actorUserId: agent.id, ip: '1.2.3.4' });
  assert.ok(grant.token);
  assert.ok(grant.expiresAt instanceof Date);

  const [row] = await db.select().from(auditLog).where(eq(auditLog.action, 'support.impersonate.start'));
  assert.equal(row.actorUserId, agent.id);
  assert.equal(row.actorType, 'ADMIN');
  assert.equal(row.targetType, 'user');
  assert.equal(row.targetId, target.id);
});
