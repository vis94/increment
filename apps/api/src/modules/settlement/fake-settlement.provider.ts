import type {
  CalculateTaxInput,
  ChargeResult,
  CreateChargeInput,
  SettlementEvent,
  SettlementProvider,
  TaxResult,
} from './settlement-provider';

// Dev/test settlement provider (mirrors FakeIdentityProvider). Selected when STRIPE_SECRET_KEY
// is unset, so the whole checkout saga runs end-to-end with no Stripe account — PaymentIntent
// ids are derived deterministically from the order id, and webhooks are trusted JSON (no
// signature). PGlite tests use this. Never selected in production (secret key is always set).
export class FakeSettlementProvider implements SettlementProvider {
  // Optional flat tax rate (basis points) so tests can exercise the tax pipeline deterministically.
  // Default 0 ⇒ no tax, matching the production no-address (untaxed) path.
  constructor(private readonly taxRateBps = 0) {}

  async createCharge(input: CreateChargeInput): Promise<ChargeResult> {
    // Deterministic from order id ⇒ a retry yields the same intent (mimics F3 idempotency).
    const paymentIntentId = `pi_fake_${input.orderId}`;
    return { paymentIntentId, clientSecret: `${paymentIntentId}_secret_fake` };
  }

  async calculateTax(input: CalculateTaxInput): Promise<TaxResult> {
    // No address ⇒ no nexus ⇒ no tax, same as the real provider.
    if (!input.address?.country) return { taxCents: 0 };
    return { taxCents: Math.round((input.taxableAmountCents * this.taxRateBps) / 10000) };
  }

  verifyWebhook(rawBody: Buffer | string, _signature: string | undefined): SettlementEvent {
    const body = typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8');
    const evt = JSON.parse(body) as {
      id?: string;
      type?: string;
      data?: { object?: { id?: string; amount?: number } };
    };
    const rawType = evt.type ?? 'unknown';
    const type: SettlementEvent['type'] =
      rawType === 'payment_intent.succeeded'
        ? 'payment_succeeded'
        : rawType === 'payment_intent.payment_failed'
          ? 'payment_failed'
          : 'unhandled';
    return {
      id: evt.id ?? `evt_fake_${evt.data?.object?.id ?? 'unknown'}`,
      type,
      rawType,
      paymentIntentId: evt.data?.object?.id,
      amountCents: evt.data?.object?.amount,
    };
  }
}
