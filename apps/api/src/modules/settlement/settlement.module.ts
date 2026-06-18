import { Module } from '@nestjs/common';
import { SETTLEMENT_PROVIDER } from './settlement-provider';
import { settlementProviderFactory } from './create-settlement-provider';
import { ConnectService } from './connect.service';
import { RefundService } from './refund.service';
import { SettlementWebhookService } from './settlement-webhook.service';
import { SettlementController } from './settlement.controller';

// Settlement context (§8). Selects the real Stripe provider when configured, else a Fake
// (dev/tests) — exactly mirroring the IdentityModule's Clerk/Fake selection. Exports only
// the provider token + ConnectService; the Stripe SDK never escapes this module (HR-1).
// ConnectService (Phase 5) drives Connect onboarding and syncs status into the org via the
// identity seam (HR-2); it's exported so ordering can route account.updated webhooks to it.
@Module({
  controllers: [SettlementController],
  providers: [settlementProviderFactory, ConnectService, RefundService, SettlementWebhookService],
  exports: [SETTLEMENT_PROVIDER, ConnectService, RefundService, SettlementWebhookService],
})
export class SettlementModule {}
