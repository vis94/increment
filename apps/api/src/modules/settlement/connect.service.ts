import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { DB } from '../../db/db.module';
import { processedWebhookEvents } from '../../db/schema/settlement';
import { ConflictError } from '../../shared/errors';
import {
  applyConnectStatus,
  getConnectStatus,
  resetConnectAccount,
  setConnectAccountId,
} from '../identity/org.service';
import {
  SETTLEMENT_PROVIDER,
  type ConnectAccountStatus,
  type SettlementEvent,
  type SettlementProvider,
} from './settlement-provider';

type AnyDb = PgDatabase<any, any, any>;

// What the organizer dashboard needs to render the "Payments & payouts" panel.
export interface ConnectStatusView extends ConnectAccountStatus {
  needsOnboarding: boolean; // no account yet, or KYC not submitted — show "Set up payouts"
}

// Connect onboarding + Connect-related webhook handling (Phase 5). Owns the Stripe-side account
// lifecycle (via SETTLEMENT_PROVIDER, HR-1) and syncs status into the org through identity's seam
// (HR-2 — the organizations table stays identity's to write). All Stripe calls happen OUTSIDE any
// DB transaction (HR-4). This is also the extension point later slices hang refund/dispute/payout
// webhook handling off (handleOpsEvent).
@Injectable()
export class ConnectService {
  private readonly log = new Logger('ConnectService');

  constructor(
    @Inject(DB) private readonly db: AnyDb,
    @Inject(SETTLEMENT_PROVIDER) private readonly settlement: SettlementProvider,
  ) {}

  // Start (or resume) Stripe Express onboarding. Creates the connected account on first call and
  // persists its id via identity, then returns a fresh Stripe-hosted onboarding link.
  async startOnboarding(
    orgId: string,
    urls: { returnUrl: string; refreshUrl: string },
    email?: string,
  ): Promise<{ url: string }> {
    const status = await getConnectStatus(this.db, orgId);
    if (!status) throw new NotFoundException('organization not found');

    let accountId = status.stripeAccountId;
    if (!accountId) {
      const created = await this.settlement.createConnectAccount({ orgId, email });
      accountId = created.accountId;
      await setConnectAccountId(this.db, orgId, accountId);
    }

    return this.settlement.createAccountOnboardingLink({
      accountId,
      returnUrl: urls.returnUrl,
      refreshUrl: urls.refreshUrl,
    });
  }

  // Admin reset of a stuck/wrong Connect account (Phase 6). Money-safety: refuse if the account
  // still holds a balance (available or pending) so funds are never orphaned. Stripe read happens
  // OUTSIDE any tx (HR-4); then identity clears the binding so the org can re-onboard fresh.
  async resetConnectAccount(orgId: string): Promise<{ reset: true; clearedAccountId: string }> {
    const status = await getConnectStatus(this.db, orgId);
    if (!status) throw new NotFoundException('organization not found');
    if (!status.stripeAccountId) throw new ConflictError('org has no Connect account to reset');

    const balanceCents = await this.settlement.getAccountBalanceCents(status.stripeAccountId);
    if (balanceCents !== 0) {
      throw new ConflictError(
        `Connect account still holds a balance (${balanceCents} minor units) — cannot reset until it is zero`,
      );
    }

    await resetConnectAccount(this.db, orgId);
    this.log.log(`reset Connect account ${status.stripeAccountId} for org ${orgId}`);
    return { reset: true, clearedAccountId: status.stripeAccountId };
  }

  // Read current status, refreshing from Stripe when an account exists (belt-and-suspenders for
  // the account.updated webhook — e.g. the organizer just returned from onboarding).
  async refreshStatus(orgId: string): Promise<ConnectStatusView> {
    const status = await getConnectStatus(this.db, orgId);
    if (!status) throw new NotFoundException('organization not found');

    if (!status.stripeAccountId) {
      return { chargesEnabled: false, payoutsEnabled: false, detailsSubmitted: false, needsOnboarding: true };
    }

    const fresh = await this.settlement.getAccountStatus(status.stripeAccountId);
    await applyConnectStatus(this.db, { stripeAccountId: status.stripeAccountId, ...fresh });
    return { ...fresh, needsOnboarding: !fresh.detailsSubmitted };
  }

  // Connect-related webhook events (currently account.updated). Deduped exactly-once against the
  // settlement-owned processed_webhook_events table (F6), mirroring the payment webhook path.
  async handleOpsEvent(evt: SettlementEvent): Promise<{ status: 'applied' | 'duplicate' | 'ignored' }> {
    const inserted = await this.db
      .insert(processedWebhookEvents)
      .values({ eventId: evt.id, type: evt.rawType })
      .onConflictDoNothing()
      .returning({ eventId: processedWebhookEvents.eventId });
    if (inserted.length === 0) return { status: 'duplicate' };

    if (evt.type === 'account_updated' && evt.account) {
      await applyConnectStatus(this.db, {
        stripeAccountId: evt.account.id,
        chargesEnabled: evt.account.chargesEnabled,
        payoutsEnabled: evt.account.payoutsEnabled,
        detailsSubmitted: evt.account.detailsSubmitted,
      });
      this.log.log(`account ${evt.account.id}: charges=${evt.account.chargesEnabled} payouts=${evt.account.payoutsEnabled}`);
      return { status: 'applied' };
    }
    return { status: 'ignored' };
  }
}
