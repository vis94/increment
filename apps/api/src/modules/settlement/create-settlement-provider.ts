import { SETTLEMENT_PROVIDER, type SettlementProvider } from './settlement-provider';
import { StripeConnectProvider } from './stripe-connect.provider';
import { FakeSettlementProvider } from './fake-settlement.provider';

// Selects the real Stripe provider when configured, else a Fake (dev/tests) — mirroring the
// identity Clerk/Fake selection. Shared by SettlementModule's DI factory AND the worker (which
// runs background refund/cancellation jobs outside Nest). The Stripe SDK stays inside this
// module (HR-1); callers depend on this factory / the SettlementProvider interface, never Stripe.
export function createSettlementProvider(): SettlementProvider {
  return process.env.STRIPE_SECRET_KEY ? new StripeConnectProvider() : new FakeSettlementProvider();
}

export const settlementProviderFactory = {
  provide: SETTLEMENT_PROVIDER,
  useFactory: createSettlementProvider,
};
