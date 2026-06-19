import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../../db/test-db';
import { organizationInvitations, organizationMemberships, organizations, users } from '../../db/schema/identity';
import { auditLog } from '../../db/schema/audit';
import { outbox } from '../../db/schema/outbox';
import { ensureRolesSeeded } from './seed-roles';
import { InvitationsService } from './invitations.service';
import { AdminService } from '../admin/admin.service';
import { ConnectService } from '../settlement/connect.service';
import { FakeSettlementProvider } from '../settlement/fake-settlement.provider';
import { buildPrincipal } from './authz.service';
import { can } from './principal';
import { ROLE } from './roles';
import { PERMISSIONS } from './permissions';

type Db = Awaited<ReturnType<typeof createTestDb>>['db'];

async function seedOrg(db: Db) {
  await ensureRolesSeeded(db);
  const [org] = await db.insert(organizations).values({ name: 'Acme', slug: 'acme' }).returning({ id: organizations.id });
  const [owner] = await db.insert(users).values({ email: 'owner@acme.test', status: 'REGISTERED' }).returning({ id: users.id });
  return { orgId: org.id, ownerId: owner.id };
}

const svc = (db: Db) => new InvitationsService(db);

test('owner invites staff → PENDING invite, email enqueued, audit row (INV-9/HR-6)', async () => {
  const { db } = await createTestDb();
  const { orgId, ownerId } = await seedOrg(db);

  const inv = await svc(db).createInvitation({
    organizationId: orgId,
    email: 'Staffer@Acme.Test',
    roleKey: ROLE.ORG_STAFF,
    invitedByUserId: ownerId,
  });
  assert.ok(inv.token.startsWith('invite_'));
  assert.equal(inv.email, 'staffer@acme.test', 'email normalized');

  const [row] = await db.select().from(organizationInvitations).where(eq(organizationInvitations.id, inv.id));
  assert.equal(row.status, 'PENDING');

  const jobs = await db.select().from(outbox).where(eq(outbox.job, 'send-invitation'));
  assert.equal(jobs.length, 1, 'invitation email enqueued in the same tx');
  assert.deepEqual(jobs[0].data, { invitationId: inv.id });

  const audits = await db.select().from(auditLog).where(eq(auditLog.action, 'org.invitation.create'));
  assert.equal(audits.length, 1);
  assert.equal(audits[0].actorUserId, ownerId);
});

test('claim binds a membership with the invited role and merges by email (§4.2, INV-7)', async () => {
  const { db } = await createTestDb();
  const { orgId, ownerId } = await seedOrg(db);
  const inv = await svc(db).createInvitation({ organizationId: orgId, email: 'staff@acme.test', roleKey: ROLE.ORG_STAFF, invitedByUserId: ownerId });

  // The invitee logs in (becomes a REGISTERED user) and claims with the matching email.
  const [staffUser] = await db.insert(users).values({ email: 'staff@acme.test', status: 'REGISTERED' }).returning({ id: users.id });
  const res = await svc(db).acceptInvitation({ token: inv.token, userId: staffUser.id, userEmail: 'staff@acme.test' });
  assert.equal(res.organizationId, orgId);
  assert.equal(res.roleKey, ROLE.ORG_STAFF);
  assert.equal(res.alreadyMember, false);

  const [updated] = await db.select().from(organizationInvitations).where(eq(organizationInvitations.id, inv.id));
  assert.equal(updated.status, 'ACCEPTED');
  assert.equal(updated.acceptedByUserId, staffUser.id);

  // Membership now grants exactly the staff permissions (view/scan), not money actions.
  const principal = await buildPrincipal(db, { id: staffUser.id, email: 'staff@acme.test' });
  assert.equal(can(principal, PERMISSIONS.EVENT_VIEW, orgId), true);
  assert.equal(can(principal, PERMISSIONS.TICKET_SCAN, orgId), true);
  assert.equal(can(principal, PERMISSIONS.REFUND_ISSUE, orgId), false);
  assert.equal(can(principal, PERMISSIONS.ORG_MANAGE_MEMBERS, orgId), false);

  const audits = await db.select().from(auditLog).where(eq(auditLog.action, 'org.invitation.accept'));
  assert.equal(audits.length, 1);
});

test('claim rejects a different email, and a double-claim is idempotent-safe', async () => {
  const { db } = await createTestDb();
  const { orgId, ownerId } = await seedOrg(db);
  const inv = await svc(db).createInvitation({ organizationId: orgId, email: 'staff@acme.test', roleKey: ROLE.ORG_STAFF, invitedByUserId: ownerId });
  const [other] = await db.insert(users).values({ email: 'someone@else.test', status: 'REGISTERED' }).returning({ id: users.id });

  await assert.rejects(
    () => svc(db).acceptInvitation({ token: inv.token, userId: other.id, userEmail: 'someone@else.test' }),
    /different email/,
  );
  // Invite stays claimable for the right person.
  const [staff] = await db.insert(users).values({ email: 'staff@acme.test', status: 'REGISTERED' }).returning({ id: users.id });
  await svc(db).acceptInvitation({ token: inv.token, userId: staff.id, userEmail: 'staff@acme.test' });
  // A second accept of a now-ACCEPTED invite is rejected.
  await assert.rejects(
    () => svc(db).acceptInvitation({ token: inv.token, userId: staff.id, userEmail: 'staff@acme.test' }),
    /already accepted/,
  );
});

test('revoked and expired invites cannot be claimed', async () => {
  const { db } = await createTestDb();
  const { orgId, ownerId } = await seedOrg(db);

  // Revoke path.
  const a = await svc(db).createInvitation({ organizationId: orgId, email: 'a@acme.test', roleKey: ROLE.ORG_STAFF, invitedByUserId: ownerId });
  await svc(db).revokeInvitation({ organizationId: orgId, invitationId: a.id, actorUserId: ownerId });
  const [ar] = await db.select().from(organizationInvitations).where(eq(organizationInvitations.id, a.id));
  assert.equal(ar.status, 'REVOKED');
  const [ua] = await db.insert(users).values({ email: 'a@acme.test', status: 'REGISTERED' }).returning({ id: users.id });
  await assert.rejects(() => svc(db).acceptInvitation({ token: a.token, userId: ua.id, userEmail: 'a@acme.test' }), /revoked/);

  // Expiry path — force expiresAt into the past.
  const b = await svc(db).createInvitation({ organizationId: orgId, email: 'b@acme.test', roleKey: ROLE.ORG_STAFF, invitedByUserId: ownerId });
  await db.update(organizationInvitations).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(organizationInvitations.id, b.id));
  const [ub] = await db.insert(users).values({ email: 'b@acme.test', status: 'REGISTERED' }).returning({ id: users.id });
  await assert.rejects(() => svc(db).acceptInvitation({ token: b.token, userId: ub.id, userEmail: 'b@acme.test' }), /expired/);
  const [br] = await db.select().from(organizationInvitations).where(eq(organizationInvitations.id, b.id));
  assert.equal(br.status, 'EXPIRED', 'expired invite is marked EXPIRED on claim attempt');
});

test('admin-initiated onboarding creates an ownerless org + an org.owner invite (ADR-012)', async () => {
  const { db } = await createTestDb();
  await ensureRolesSeeded(db);
  const admin = new AdminService(db, new InvitationsService(db), new ConnectService(db, new FakeSettlementProvider()));
  const [adminUser] = await db.insert(users).values({ email: 'admin@platform.test', status: 'REGISTERED' }).returning({ id: users.id });

  const { organization, invitation } = await admin.createOrgWithOwnerInvite({
    name: 'Promoter Co',
    slug: 'promoter-co',
    ownerEmail: 'boss@promoter.co',
    actorUserId: adminUser.id,
    ip: null,
  });
  assert.equal(invitation.roleKey, ROLE.ORG_OWNER);

  // No membership exists yet — the org is ownerless until the invite is claimed.
  const members = await db.select().from(organizationMemberships).where(eq(organizationMemberships.organizationId, organization.id));
  assert.equal(members.length, 0);

  // org.create is audit-logged by the admin.
  const created = await db.select().from(auditLog).where(eq(auditLog.action, 'org.create'));
  assert.equal(created.length, 1);
  assert.equal(created[0].actorType, 'ADMIN');

  // The owner claims → becomes org.owner with full org permissions.
  const [owner] = await db.insert(users).values({ email: 'boss@promoter.co', status: 'REGISTERED' }).returning({ id: users.id });
  await new InvitationsService(db).acceptInvitation({ token: invitation.token, userId: owner.id, userEmail: 'boss@promoter.co' });
  const principal = await buildPrincipal(db, { id: owner.id, email: 'boss@promoter.co' });
  assert.equal(can(principal, PERMISSIONS.ORG_MANAGE_MEMBERS, organization.id), true);
  assert.equal(can(principal, PERMISSIONS.CONNECT_MANAGE, organization.id), true);
});
