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

// Buyer location for sales-tax nexus (ADR-011). Without it, no US tax can be computed.
export interface TaxAddress {
  country?: string; // ISO-3166 alpha-2, e.g. 'US'
  postalCode?: string;
  state?: string; // e.g. 'CA'
}

export interface CalculateTaxInput {
  reference: string; // our id (hold group / order) for the provider's calculation record
  currency: string;
  taxableAmountCents: number; // the post-discount, taxable portion of the order
  address?: TaxAddress | null;
}

export interface TaxResult {
  taxCents: number;
  taxCalculationId?: string; // provider calculation id, referenced when finalizing (Stripe Tax)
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
   * Calculate sales tax on the taxable portion of an order (ADR-011 — Stripe Tax for the real
   * provider, so it stays inside settlement, HR-1). A network call: MUST be invoked OUTSIDE any
   * DB transaction (HR-4). Returns 0 when no address is available (can't establish nexus).
   */
  calculateTax(input: CalculateTaxInput): Promise<TaxResult>;

  /**
   * Verify a webhook's authenticity and normalize it. For Stripe this checks the signature
   * with the endpoint secret; the Stripe SDK stays inside this module (HR-1). Throws if the
   * signature is invalid.
   */
  verifyWebhook(rawBody: Buffer | string, signature: string | undefined): SettlementEvent;
}
