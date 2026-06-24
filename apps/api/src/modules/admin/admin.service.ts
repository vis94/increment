import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { DB } from '../../db/db.module';
import { auditLog } from '../../db/schema/audit';
import { recordAudit } from '../../shared/audit';
import { getMaintenanceState, setMaintenanceMode, type MaintenanceState } from '../../shared/platform-flags';
import {
  createOrganization,
  getOrganizationForAdmin,
  listOrganizationsForAdmin,
  setOrgFeeOverride,
  suspendOrganization,
  unsuspendOrganization,
  type AdminOrganization,
} from '../identity/org.service';
import { InvitationsService, type CreatedInvitation } from '../identity/invitations.service';
import { ConnectService } from '../settlement/connect.service';
import { ROLE } from '../identity/roles';

type AnyDb = PgDatabase<any, any, any>;

// Platform-admin operations (Phase 6, ADR-012). This surface owns NO tables (HR-2): it reads and
// mutates orgs strictly through identity's provider functions, and writes every privileged action
// to the append-only audit log (INV-9) in the SAME transaction as the effect. Authorization is the
// controller's @RequirePermissions (platform-scoped keys, INV-6) — this service assumes the caller
// is already authorized and just records who did what.
@Injectable()
export class AdminService {
  constructor(
    @Inject(DB) private readonly db: AnyDb,
    private readonly invitations: InvitationsService,
    private readonly connect: ConnectService,
  ) {}

  listOrganizations(opts: { query?: string } = {}): Promise<AdminOrganization[]> {
    return listOrganizationsForAdmin(this.db, opts);
  }

  // Admin-initiated (white-glove) onboarding (ADR-012): create the org and email its owner a claim
  // invite. The owner still completes their OWN Stripe Connect KYC after claiming — admins never
  // bypass charges_enabled. Org creation + audit commit atomically; the owner invite (its own tx,
  // with the email enqueue + audit) follows.
  async createOrgWithOwnerInvite(input: {
    name: string;
    slug: string;
    ownerEmail: string;
    actorUserId: string;
    ip: string | null;
  }): Promise<{ organization: AdminOrganization; invitation: CreatedInvitation }> {
    const name = input.name?.trim();
    const slug = input.slug?.trim();
    const ownerEmail = input.ownerEmail?.trim();
    if (!name || !slug) throw new BadRequestException('name and slug are required');
    if (!ownerEmail) throw new BadRequestException('ownerEmail is required');

    const org = await this.db.transaction(async (tx) => {
      const created = await createOrganization(tx, { name, slug });
      await recordAudit(tx, {
        action: 'org.create',
        actorUserId: input.actorUserId,
        actorType: 'ADMIN',
        targetType: 'organization',
        targetId: created.id,
        organizationId: created.id,
        metadata: { name, slug, ownerEmail },
        ip: input.ip,
      });
      return created;
    });

    const invitation = await this.invitations.createInvitation({
      organizationId: org.id,
      email: ownerEmail,
      roleKey: ROLE.ORG_OWNER,
      invitedByUserId: input.actorUserId,
      actorType: 'ADMIN',
      ip: input.ip,
    });

    const organization = await this.getOrganization(org.id);
    return { organization, invitation };
  }

  async getOrganization(orgId: string): Promise<AdminOrganization> {
    const org = await getOrganizationForAdmin(this.db, orgId);
    if (!org) throw new NotFoundException('organization not found');
    return org;
  }

  async suspendOrg(input: {
    orgId: string;
    reason: string | null;
    actorUserId: string;
    ip: string | null;
  }): Promise<AdminOrganization> {
    await this.db.transaction(async (tx) => {
      const ok = await suspendOrganization(tx, input.orgId, input.reason);
      if (!ok) throw new NotFoundException('organization not found');
      await recordAudit(tx, {
        action: 'org.suspend',
        actorUserId: input.actorUserId,
        actorType: 'ADMIN',
        targetType: 'organization',
        targetId: input.orgId,
        organizationId: input.orgId,
        metadata: { reason: input.reason },
        ip: input.ip,
      });
    });
    return this.getOrganization(input.orgId);
  }

  async unsuspendOrg(input: {
    orgId: string;
    actorUserId: string;
    ip: string | null;
  }): Promise<AdminOrganization> {
    await this.db.transaction(async (tx) => {
      const ok = await unsuspendOrganization(tx, input.orgId);
      if (!ok) throw new NotFoundException('organization not found');
      await recordAudit(tx, {
        action: 'org.unsuspend',
        actorUserId: input.actorUserId,
        actorType: 'ADMIN',
        targetType: 'organization',
        targetId: input.orgId,
        organizationId: input.orgId,
        ip: input.ip,
      });
    });
    return this.getOrganization(input.orgId);
  }

  async overrideFee(input: {
    orgId: string;
    feeBps: number | null;
    feeFlatCents: number | null;
    actorUserId: string;
    ip: string | null;
  }): Promise<AdminOrganization> {
    const before = await getOrganizationForAdmin(this.db, input.orgId);
    if (!before) throw new NotFoundException('organization not found');
    await this.db.transaction(async (tx) => {
      await setOrgFeeOverride(tx, input.orgId, { feeBps: input.feeBps, feeFlatCents: input.feeFlatCents });
      await recordAudit(tx, {
        action: 'org.fee_override',
        actorUserId: input.actorUserId,
        actorType: 'ADMIN',
        targetType: 'organization',
        targetId: input.orgId,
        organizationId: input.orgId,
        metadata: {
          before: { feeBps: before.feeBps, feeFlatCents: before.feeFlatCents },
          after: { feeBps: input.feeBps, feeFlatCents: input.feeFlatCents },
        },
        ip: input.ip,
      });
    });
    return this.getOrganization(input.orgId);
  }

  // Guarded reset of a stuck Connect account (Phase 6). Delegates the balance-guarded reset to
  // settlement/identity (HR-1/HR-2), then audit-logs it. The org must re-onboard afterwards.
  async resetConnect(input: {
    orgId: string;
    actorUserId: string;
    ip: string | null;
  }): Promise<AdminOrganization> {
    const result = await this.connect.resetConnectAccount(input.orgId);
    await recordAudit(this.db, {
      action: 'connect.reset',
      actorUserId: input.actorUserId,
      actorType: 'ADMIN',
      targetType: 'organization',
      targetId: input.orgId,
      organizationId: input.orgId,
      metadata: { clearedAccountId: result.clearedAccountId },
      ip: input.ip,
    });
    return this.getOrganization(input.orgId);
  }

  // Read the append-only audit log (INV-9). Optional filters; newest first; capped result set.
  async listAudit(opts: {
    organizationId?: string;
    action?: string;
    actorUserId?: string;
    limit?: number;
  } = {}): Promise<(typeof auditLog.$inferSelect)[]> {
    const limit = Math.min(opts.limit ?? 100, 500);
    const conds = [];
    if (opts.organizationId) conds.push(eq(auditLog.organizationId, opts.organizationId));
    if (opts.action) conds.push(eq(auditLog.action, opts.action));
    if (opts.actorUserId) conds.push(eq(auditLog.actorUserId, opts.actorUserId));
    return this.db
      .select()
      .from(auditLog)
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(auditLog.createdAt))
      .limit(limit);
  }

  // Global maintenance-mode kill switch (9.6) — halts ALL new holds/orders platform-wide without a
  // deploy (incident safety valve; distinct from per-org suspend). Audit-logged (INV-9), atomically.
  async setMaintenance(input: {
    enabled: boolean;
    note: string | null;
    actorUserId: string;
    ip: string | null;
  }): Promise<MaintenanceState> {
    return this.db.transaction(async (tx) => {
      const state = await setMaintenanceMode(tx, { enabled: input.enabled, note: input.note });
      await recordAudit(tx, {
        action: 'maintenance.toggle',
        actorUserId: input.actorUserId,
        actorType: 'ADMIN',
        targetType: 'platform',
        targetId: 'global',
        metadata: { enabled: input.enabled, note: input.note },
        ip: input.ip,
      });
      return state;
    });
  }

  getMaintenance(): Promise<MaintenanceState> {
    return getMaintenanceState(this.db);
  }
}
