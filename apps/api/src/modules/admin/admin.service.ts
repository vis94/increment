import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { DB } from '../../db/db.module';
import { auditLog } from '../../db/schema/audit';
import { deadLetterJobs } from '../../db/schema/outbox';
import { recordAudit } from '../../shared/audit';
import { enqueueInTx } from '../../shared/queue/outbox';
import { JOB, type JobName } from '../../shared/queue/queue';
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

  // Dead-letter queue ops (9.6). A durable money/delivery job that exhausts its pg-boss retries lands
  // in dead_letter_jobs with its payload (worker's dead-letter handler). These two methods let ops
  // see what died and replay it once the underlying cause is fixed. Read newest-first; `resolved`
  // filters out (or to) jobs already replayed/handled.
  listDeadLetterJobs(opts: { queue?: string; resolved?: boolean; limit?: number } = {}): Promise<
    (typeof deadLetterJobs.$inferSelect)[]
  > {
    // Guard against a non-numeric/garbage ?limit (Number('x') ⇒ NaN) reaching `.limit()` as LIMIT NaN.
    const requested = Number.isInteger(opts.limit) && opts.limit! > 0 ? opts.limit! : 100;
    const limit = Math.min(requested, 500);
    const conds = [];
    if (opts.queue) conds.push(eq(deadLetterJobs.queue, opts.queue));
    if (opts.resolved === true) conds.push(sql`${deadLetterJobs.resolvedAt} IS NOT NULL`);
    if (opts.resolved === false) conds.push(isNull(deadLetterJobs.resolvedAt));
    return this.db
      .select()
      .from(deadLetterJobs)
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(deadLetterJobs.createdAt))
      .limit(limit);
  }

  // Replay a dead-lettered job: re-enqueue its original payload via the transactional outbox (HR-6 —
  // the API doesn't talk to pg-boss directly; the worker's relay drains the outbox into the queue),
  // mark the DLQ row resolved, and audit it — all atomically. Guards: the row must exist, must not be
  // already resolved (idempotent — no double replay), and its queue must be a known durable job
  // (a stored payload for an unknown queue is never silently re-enqueued). The money/fulfillment
  // targets are idempotent (unique-index / status-guarded), so an at-least-once replay never
  // double-charges/refunds/issues; send-invitation isn't idempotent, but its replay is a deliberate
  // ops re-send and it skips an already-claimed invite (PENDING guard), so it's safe to replay too.
  // `resolvedAt` means "replay was dispatched" — if the job fails again the worker dead-letters a
  // fresh row, which reappears in the unresolved queue.
  async replayDeadLetter(input: {
    id: string;
    actorUserId: string;
    ip: string | null;
  }): Promise<{ id: string; queue: string; resolvedAt: Date }> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(deadLetterJobs)
        .where(eq(deadLetterJobs.id, input.id))
        .limit(1)
        .for('update');
      if (!row) throw new NotFoundException('dead-letter job not found');
      if (row.resolvedAt) throw new BadRequestException('dead-letter job already resolved');
      if (!isKnownJob(row.queue)) {
        throw new BadRequestException(`unknown queue "${row.queue}" — cannot replay`);
      }

      await enqueueInTx(tx, row.queue, row.data as object);
      const [updated] = await tx
        .update(deadLetterJobs)
        .set({ resolvedAt: sql`now()` })
        .where(eq(deadLetterJobs.id, input.id))
        .returning({ resolvedAt: deadLetterJobs.resolvedAt });
      // Most durable-job payloads carry the affected tenant — surface it on the audit row so the
      // replay shows up in org-scoped audit queries (INV-3/INV-9), not just the global trail.
      const organizationId =
        typeof (row.data as { organizationId?: unknown })?.organizationId === 'string'
          ? (row.data as { organizationId: string }).organizationId
          : null;
      await recordAudit(tx, {
        action: 'dlq.replay',
        actorUserId: input.actorUserId,
        actorType: 'ADMIN',
        targetType: 'dead_letter_job',
        targetId: input.id,
        organizationId,
        metadata: { queue: row.queue, jobId: row.jobId },
        ip: input.ip,
      });
      return { id: input.id, queue: row.queue, resolvedAt: updated.resolvedAt! };
    });
  }
}

const KNOWN_JOBS = new Set<string>(Object.values(JOB));
function isKnownJob(name: string): name is JobName {
  return KNOWN_JOBS.has(name);
}
