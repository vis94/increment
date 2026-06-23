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
// so the settlement provider stays swappable. 'account_updated' carries Connect KYC status
// (Phase 5) so the org's selling eligibility (charges_enabled) syncs off the webhook;
// 'charge_refunded' reconciles refunds (incl. ones issued from the Stripe dashboard).
export type SettlementEventType =
  | 'payment_succeeded'
  | 'payment_failed'
  | 'account_updated'
  | 'charge_refunded'
  | 'dispute_updated'
  | 'payout_updated'
  | 'unhandled';

// Connect account capability status — what gates whether an org may sell / be paid out.
export interface ConnectAccountStatus {
  chargesEnabled: boolean; // Stripe will route destination charges here
  payoutsEnabled: boolean; // Stripe will pay out to the org's bank
  detailsSubmitted: boolean; // KYC form completed (distinguishes "never started" from "pending")
}

// Provider-neutral statuses (the provider maps its vendor-specific values to these).
export type DisputeStatusValue = 'NEEDS_RESPONSE' | 'UNDER_REVIEW' | 'WON' | 'LOST';
export type PayoutStatusValue = 'PENDING' | 'IN_TRANSIT' | 'PAID' | 'FAILED';

// Provider-neutral payment-intent state, polled by the reconciliation safety-net (9.6) to recover
// orders whose webhook was lost. 'succeeded' is the only state that finalizes an order; everything
// else (still in flight / abandoned / canceled) is left for the buyer or the reservation sweeper.
export type PaymentIntentStatusValue = 'succeeded' | 'processing' | 'requires_action' | 'canceled' | 'other';
export interface PaymentIntentState {
  paymentIntentId: string;
  status: PaymentIntentStatusValue;
  amountCents: number | null;
}

export interface SettlementEvent {
  id: string; // provider event id — recorded for webhook dedup (§7.2 #3, F6)
  type: SettlementEventType;
  rawType: string; // original provider event type, for the audit record
  paymentIntentId?: string;
  amountCents?: number;
  // Present on 'account_updated' — the connected account id plus its current capabilities.
  account?: { id: string } & ConnectAccountStatus;
  // Present on 'charge_refunded' — cumulative amount refunded on the charge + the latest refund id.
  refund?: { amountRefundedCents: number; refundId?: string };
  // Present on 'dispute_updated' — a chargeback against one of our charges (matched by payment intent).
  dispute?: {
    id: string;
    paymentIntentId?: string;
    amountCents: number;
    currency: string;
    status: DisputeStatusValue;
    reason?: string;
    evidenceDueBy?: string; // ISO
  };
  // Present on 'payout_updated' — a payout on the organizer's CONNECTED account (event.account).
  connectedAccountId?: string; // the Connect event's `account` (organizer's Stripe account)
  payout?: {
    id: string;
    amountCents: number;
    currency: string;
    status: PayoutStatusValue;
    arrivalDate?: string; // ISO
  };
}

export interface IssueRefundInput {
  orderId: string; // our id — basis for the Stripe idempotency key (no double-refund on retry)
  paymentIntentId: string; // the charge to refund (Stripe accepts payment_intent)
  amountCents: number; // how much to refund (full or partial), server-computed (INV-5)
  reason?: string; // our free-text reason (stored on the refund row, not sent to Stripe)
}

export interface RefundResult {
  refundId: string;
  status: 'PENDING' | 'SUCCEEDED' | 'FAILED';
  amountCents: number;
}

export interface CreateConnectAccountInput {
  orgId: string; // our tenant id — stored as Stripe account metadata for traceability
  email?: string; // prefills the Stripe onboarding form
  country?: string; // ISO-3166 alpha-2; defaults to 'US' (single-region v1)
}

export interface OnboardingLinkInput {
  accountId: string;
  returnUrl: string; // Stripe redirects here when the org finishes/clicks done
  refreshUrl: string; // Stripe redirects here if the link expires and needs regenerating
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

  /**
   * Create a connected account for an organizer (Connect Express). Returns the provider account
   * id, which identity persists on the org. Pure network call — invoke OUTSIDE any DB tx (HR-4).
   */
  createConnectAccount(input: CreateConnectAccountInput): Promise<{ accountId: string }>;

  /**
   * Mint a one-time, Stripe-hosted KYC/onboarding link for a connected account. The organizer
   * completes verification with Stripe directly (we never touch that PII). Network call (HR-4).
   */
  createAccountOnboardingLink(input: OnboardingLinkInput): Promise<{ url: string }>;

  /**
   * Fetch a connected account's current capability status — used as a belt-and-suspenders sync
   * when the organizer returns from onboarding (the authoritative path is the account.updated
   * webhook). Network call (HR-4).
   */
  getAccountStatus(accountId: string): Promise<ConnectAccountStatus>;

  /**
   * The connected account's total balance (available + pending), in minor units. Used as the
   * money-safety guard before an admin resets/repoints an org's Connect account — we never orphan
   * an account still holding funds (ADR-002, Phase 6). Network call (HR-4).
   */
  getAccountBalanceCents(accountId: string): Promise<number>;

  /**
   * Refund (all or part of) a charge (F10). For destination charges this reverses the platform
   * application fee and the organizer transfer proportionally, so the money unwinds correctly.
   * Idempotent on the order id. Network call — invoke OUTSIDE any DB tx (HR-4).
   */
  issueRefund(input: IssueRefundInput): Promise<RefundResult>;

  /**
   * Retrieve a payment intent's current state directly from the provider — the reconciliation
   * safety-net (9.6) uses this to find orders whose `payment_intent.succeeded` webhook never
   * arrived and finalize them. Read-only network call — invoke OUTSIDE any DB tx (HR-4).
   */
  retrievePaymentIntent(paymentIntentId: string): Promise<PaymentIntentState>;
}
