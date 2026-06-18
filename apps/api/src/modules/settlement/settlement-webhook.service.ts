import { Inject, Injectable, Logger } from '@nestjs/common';
import { desc, eq } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { DB } from '../../db/db.module';
import { disputes, payments, payouts, processedWebhookEvents } from '../../db/schema/settlement';
import { getOrgIdByStripeAccount } from '../identity/org.service';
import type { SettlementEvent } from './settlement-provider';

type AnyDb = PgDatabase<any, any, any>;

// Settlement-side webhook ingestion (Phase 5, Slice 5): chargebacks (charge.dispute.*) and payouts
// (payout.*). Both are mirrored into settlement-owned tables for organizer visibility / support.
// DB-only, so dedup + upsert run in ONE tx — exactly-once (F6). Payouts are matched to an org via
// the connected account id through the identity seam (HR-2).
@Injectable()
export class SettlementWebhookService {
  private readonly log = new Logger('SettlementWebhookService');

  constructor(@Inject(DB) private readonly db: AnyDb) {}

  async handleOpsEvent(evt: SettlementEvent): Promise<{ status: 'applied' | 'duplicate' | 'ignored' }> {
    return this.db.transaction(async (tx) => {
      const inserted = await tx
        .insert(processedWebhookEvents)
        .values({ eventId: evt.id, type: evt.rawType })
        .onConflictDoNothing()
        .returning({ eventId: processedWebhookEvents.eventId });
      if (inserted.length === 0) return { status: 'duplicate' };

      if (evt.type === 'dispute_updated' && evt.dispute) return this.applyDispute(tx, evt.dispute);
      if (evt.type === 'payout_updated' && evt.payout) return this.applyPayout(tx, evt.payout, evt.connectedAccountId);
      return { status: 'ignored' };
    });
  }

  private async applyDispute(tx: AnyDb, d: NonNullable<SettlementEvent['dispute']>) {
    if (!d.paymentIntentId) return { status: 'ignored' as const };
    const [pay] = await tx
      .select({ id: payments.id })
      .from(payments)
      .where(eq(payments.providerPaymentIntentId, d.paymentIntentId));
    if (!pay) return { status: 'ignored' as const }; // a dispute on a charge we don't have

    const due = d.evidenceDueBy ? new Date(d.evidenceDueBy) : null;
    await tx
      .insert(disputes)
      .values({
        paymentId: pay.id,
        providerDisputeId: d.id,
        amountCents: d.amountCents,
        currency: d.currency.toUpperCase(),
        status: d.status,
        reason: d.reason,
        evidenceDueBy: due,
      })
      .onConflictDoUpdate({
        target: disputes.providerDisputeId,
        set: { status: d.status, amountCents: d.amountCents, reason: d.reason, evidenceDueBy: due },
      });
    this.log.log(`dispute ${d.id} ${d.status} on payment ${pay.id}`);
    return { status: 'applied' as const };
  }

  private async applyPayout(tx: AnyDb, p: NonNullable<SettlementEvent['payout']>, accountId?: string) {
    if (!accountId) return { status: 'ignored' as const };
    const orgId = await getOrgIdByStripeAccount(tx, accountId);
    if (!orgId) return { status: 'ignored' as const }; // payout for an account we don't track

    const arrival = p.arrivalDate ? new Date(p.arrivalDate) : null;
    await tx
      .insert(payouts)
      .values({
        organizationId: orgId,
        providerPayoutId: p.id,
        amountCents: p.amountCents,
        currency: p.currency.toUpperCase(),
        status: p.status,
        arrivalDate: arrival,
      })
      .onConflictDoUpdate({
        target: payouts.providerPayoutId,
        set: { status: p.status, amountCents: p.amountCents, arrivalDate: arrival },
      });
    this.log.log(`payout ${p.id} ${p.status} for org ${orgId}`);
    return { status: 'applied' as const };
  }

  // Organizer payouts list (perm payout:view) — "when and how much" Stripe paid out.
  async listPayouts(orgId: string) {
    return this.db
      .select({
        id: payouts.id,
        amountCents: payouts.amountCents,
        currency: payouts.currency,
        status: payouts.status,
        arrivalDate: payouts.arrivalDate,
        createdAt: payouts.createdAt,
      })
      .from(payouts)
      .where(eq(payouts.organizationId, orgId))
      .orderBy(desc(payouts.createdAt))
      .limit(100);
  }
}
