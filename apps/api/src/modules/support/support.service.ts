import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { DB } from '../../db/db.module';
import { recordAudit } from '../../shared/audit';
import { enqueueInTx } from '../../shared/queue/outbox';
import { JOB } from '../../shared/queue/queue';
import { findUserByEmail, getUserById, type SupportUser } from '../identity/org.service';
import { OrderRefundService } from '../ordering/refund.service';
import {
  OrderReportingService,
  type SupportOrderRow,
} from '../ordering/reporting.service';

type AnyDb = PgDatabase<any, any, any>;

// Customer-support operations (Phase 6, ADR-012). Like the admin surface, support owns NO tables:
// it reads/acts on other contexts strictly through their providers (ordering reporting + refund,
// identity reads) and records every privileged action to the audit log (INV-9). Authorization is
// the controller's platform-scoped @RequirePermissions (support:*) — this layer records who acted.
@Injectable()
export class SupportService {
  constructor(
    @Inject(DB) private readonly db: AnyDb,
    private readonly reporting: OrderReportingService,
    private readonly refunds: OrderRefundService,
  ) {}

  // Lookup by order id (uuid) or buyer email — cross-tenant.
  findOrders(query: string): Promise<SupportOrderRow[]> {
    return this.reporting.supportFindOrders(query);
  }

  async getOrder(orderId: string): Promise<SupportOrderRow> {
    const order = await this.reporting.supportGetOrder(orderId);
    if (!order) throw new NotFoundException('order not found');
    return order;
  }

  async findUser(email: string): Promise<SupportUser> {
    const user = await findUserByEmail(this.db, email);
    if (!user) throw new NotFoundException('user not found');
    return user;
  }

  // The "view as" account read: the buyer + their full cross-tenant order history (PII).
  async getUserAccount(userId: string): Promise<{ user: SupportUser; orders: SupportOrderRow[] }> {
    const user = await getUserById(this.db, userId);
    if (!user) throw new NotFoundException('user not found');
    const orders = await this.reporting.supportOrdersForUser(userId);
    return { user, orders };
  }

  // Support refund — the SAME settlement path an organizer uses; we resolve the order's org first
  // (cross-tenant) and delegate. The refund service writes the refund.issue audit with the support
  // agent as actor and revokes tickets on a full refund.
  async refund(input: {
    orderId: string;
    amountCents?: number;
    reason?: string;
    actorUserId: string;
    ip: string | null;
  }) {
    const order = await this.reporting.supportGetOrder(input.orderId);
    if (!order) throw new NotFoundException('order not found');
    return this.refunds.refundOrder({
      orgId: order.organizationId,
      orderId: input.orderId,
      amountCents: input.amountCents,
      reason: input.reason ?? 'support-initiated refund',
      actorUserId: input.actorUserId,
      ip: input.ip,
    });
  }

  // Re-deliver the order's confirmation + ticket QRs (a common support ask). Re-enqueues the
  // idempotent send-confirmation job (it no-ops if not yet paid / re-sends the same tickets).
  async resendConfirmation(input: {
    orderId: string;
    actorUserId: string;
    ip: string | null;
  }): Promise<{ queued: true }> {
    const order = await this.reporting.supportGetOrder(input.orderId);
    if (!order) throw new NotFoundException('order not found');
    if (order.status !== 'PAID' && order.status !== 'PARTIALLY_REFUNDED') {
      throw new BadRequestException(`order ${order.status} has no tickets to resend`);
    }
    await this.db.transaction(async (tx) => {
      await enqueueInTx(tx, JOB.SEND_CONFIRMATION, { orderId: input.orderId });
      await recordAudit(tx, {
        action: 'support.reissue',
        actorUserId: input.actorUserId,
        actorType: 'ADMIN',
        targetType: 'order',
        targetId: input.orderId,
        organizationId: order.organizationId,
        metadata: { kind: 'confirmation_resend' },
        ip: input.ip,
      });
    });
    return { queued: true };
  }
}
