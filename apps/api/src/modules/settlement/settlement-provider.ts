// The money seam (§8, ADR-002). Everything outside this module talks to payments through
// this interface — never the Stripe SDK directly (HR-1, import-linted). Stripe Connect now;
// a Merchant-of-Record provider can replace it later with no change to the checkout saga.

export const SETTLEMENT_PROVIDER = Symbol('SETTLEMENT_PROVIDER');

export interface CreateChargeInput {
  orderId: string; // also the Stripe idempotency key (F3) — a retry never double-charges
  amountCents: number; // total the buyer pays (face + fee), server-computed (INV-5)
  currency: string;
  applicationFeeCents: number; // platform fee — Stripe routes the rest to the organizer
  destinationAccountId: string | null; // organizer's connected account; null until onboarded
}

export interface ChargeResult {
  paymentIntentId: string;
  clientSecret: string; // returned to the browser to confirm the payment (HR-5: client confirms)
}

// Provider-neutral webhook event. The saga reacts to these, never to Stripe's own types,
// so the settlement provider stays swappable.
export type SettlementEventType = 'payment_succeeded' | 'payment_failed' | 'unhandled';

export interface SettlementEvent {
  id: string; // provider event id — recorded for webhook dedup (§7.2 #3, F6)
  type: SettlementEventType;
  rawType: string; // original provider event type, for the audit record
  paymentIntentId?: string;
  amountCents?: number;
}

export interface SettlementProvider {
  /** Create the buyer-facing charge. MUST be called OUTSIDE any DB transaction (HR-4). */
  createCharge(input: CreateChargeInput): Promise<ChargeResult>;

  /**
   * Verify a webhook's authenticity and normalize it. For Stripe this checks the signature
   * with the endpoint secret; the Stripe SDK stays inside this module (HR-1). Throws if the
   * signature is invalid.
   */
  verifyWebhook(rawBody: Buffer | string, signature: string | undefined): SettlementEvent;
}
