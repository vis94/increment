import { Module } from '@nestjs/common';
import { SETTLEMENT_PROVIDER, type SettlementProvider } from './settlement-provider';
import { StripeConnectProvider } from './stripe-connect.provider';
import { FakeSettlementProvider } from './fake-settlement.provider';

// Settlement context (§8). Selects the real Stripe provider when configured, else a Fake
// (dev/tests) — exactly mirroring the IdentityModule's Clerk/Fake selection. Exports only
// the provider token; the Stripe SDK never escapes this module (HR-1).
@Module({
  providers: [
    {
      provide: SETTLEMENT_PROVIDER,
      useFactory: (): SettlementProvider =>
        process.env.STRIPE_SECRET_KEY ? new StripeConnectProvider() : new FakeSettlementProvider(),
    },
  ],
  exports: [SETTLEMENT_PROVIDER],
})
export class SettlementModule {}
