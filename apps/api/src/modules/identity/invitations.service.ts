import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { DB } from '../../db/db.module';
import { recordAudit } from '../../shared/audit';
import { enqueueInTx } from '../../shared/queue/outbox';
import { JOB } from '../../shared/queue/queue';
import {
  acceptInvitation as acceptInvitationRow,
  createInvitationRow,
  listInvitations as listInvitationRows,
  revokeInvitation as revokeInvitationRow,
  type AcceptInvitationResult,
  type OrgInvitationView,
} from './org.service';

type AnyDb = PgDatabase<any, any, any>;

const DEFAULT_TTL_HOURS = 24 * 7; // a week to claim

export interface CreatedInvitation {
  id: string;
  email: string;
  roleKey: string;
  token: string; // raw single-use claim token (also emailed)
  expiresAt: Date;
}

// Orchestrates the invitation lifecycle (Phase 6). The raw token/data ops live in org.service
// (identity's seam); this service wraps them in a transaction with the email enqueue (HR-6) and
// the audit row (INV-9) so they commit together. The caller (controller/admin) has already passed
// the permission gate; this layer just records who acted.
@Injectable()
export class InvitationsService {
  constructor(@Inject(DB) private readonly db: AnyDb) {}

  async createInvitation(params: {
    organizationId: string;
    email: string;
    roleKey: string;
    invitedByUserId: string;
    actorType?: 'USER' | 'ADMIN';
    ttlHours?: number;
    ip?: string | null;
  }): Promise<CreatedInvitation> {
    const email = params.email?.trim();
    if (!email) throw new BadRequestException('email is required');
    const expiresAt = new Date(Date.now() + (params.ttlHours ?? DEFAULT_TTL_HOURS) * 3_600_000);

    return this.db.transaction(async (tx) => {
      const row = await createInvitationRow(tx, {
        organizationId: params.organizationId,
        email,
        roleKey: params.roleKey,
        invitedByUserId: params.invitedByUserId,
        expiresAt,
      });
      // Email is delivered by the worker (Resend/console seam); enqueued in-tx so it can't fire
      // for an invitation that rolled back, nor be lost after a commit (HR-6).
      await enqueueInTx(tx, JOB.SEND_INVITATION, { invitationId: row.id });
      await recordAudit(tx, {
        action: 'org.invitation.create',
        actorUserId: params.invitedByUserId,
        actorType: params.actorType ?? 'USER',
        targetType: 'organization',
        targetId: params.organizationId,
        organizationId: params.organizationId,
        metadata: { invitationId: row.id, email: row.email, roleKey: params.roleKey },
        ip: params.ip ?? null,
      });
      return { id: row.id, email: row.email, roleKey: params.roleKey, token: row.token, expiresAt };
    });
  }

  listInvitations(organizationId: string): Promise<OrgInvitationView[]> {
    return listInvitationRows(this.db, organizationId);
  }

  async revokeInvitation(params: {
    organizationId: string;
    invitationId: string;
    actorUserId: string;
    actorType?: 'USER' | 'ADMIN';
    ip?: string | null;
  }): Promise<{ revoked: true }> {
    await this.db.transaction(async (tx) => {
      const ok = await revokeInvitationRow(tx, params.organizationId, params.invitationId);
      if (!ok) throw new NotFoundException('no pending invitation to revoke');
      await recordAudit(tx, {
        action: 'org.invitation.revoke',
        actorUserId: params.actorUserId,
        actorType: params.actorType ?? 'USER',
        targetType: 'organization',
        targetId: params.organizationId,
        organizationId: params.organizationId,
        metadata: { invitationId: params.invitationId },
        ip: params.ip ?? null,
      });
    });
    return { revoked: true };
  }

  acceptInvitation(params: {
    token: string;
    userId: string;
    userEmail: string;
  }): Promise<AcceptInvitationResult> {
    if (!params.token?.trim()) throw new BadRequestException('token is required');
    return acceptInvitationRow(this.db, params);
  }
}
