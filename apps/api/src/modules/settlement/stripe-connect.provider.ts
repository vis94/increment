import Stripe from 'stripe';
import { Logger } from '@nestjs/common';
import type {
  CalculateTaxInput,
  ChargeResult,
  ConnectAccountStatus,
  CreateChargeInput,
  CreateConnectAccountInput,
  DisputeStatusValue,
  IssueRefundInput,
  OnboardingLinkInput,
  PaymentIntentState,
  PaymentIntentStatusValue,
  PayoutStatusValue,
  RefundResult,
  SettlementEvent,
  SettlementEventType,
  SettlementProvider,
  TaxResult,
} from './settlement-provider';

// Stripe refund.status → our provider-neutral status. Card refunds usually settle to 'succeeded'
// synchronously; some methods (and pending reversals) report 'pending' first, finalized by webhook.
function mapRefundStatus(s: string | null): RefundResult['status'] {
  return s === 'succeeded' ? 'SUCCEEDED' : s === 'failed' || s === 'canceled' ? 'FAILED' : 'PENDING';
}

// Stripe dispute/payout status → our provider-neutral enums (the rest of the app never sees Stripe values).
function mapDisputeStatus(s: string): DisputeStatusValue {
  if (s === 'won') return 'WON';
  if (s === 'lost') return 'LOST';
  if (s.includes('under_review')) return 'UNDER_REVIEW';
  return 'NEEDS_RESPONSE';
}
function mapPayoutStatus(s: string | null): PayoutStatusValue {
  return s === 'paid' ? 'PAID' : s === 'in_transit' ? 'IN_TRANSIT' : s === 'failed' || s === 'canceled' ? 'FAILED' : 'PENDING';
}
const isoFromUnix = (n?: number | null): string | undefined => (n ? new Date(n * 1000).toISOString() : undefined);
const piId = (pi: string | { id: string } | null | undefined): string | undefined =>
  typeof pi === 'string' ? pi : (pi?.id ?? undefined);

// The ONLY file permitted to import the Stripe SDK (HR-1, enforced by import-lint). Everything
// else uses SettlementProvider. Implements destination charges w/ application fee (ADR-002):
// the buyer is charged on the platform, the organizer's net is transferred to their connected
// account, and the platform keeps application_fee_amount.
export class StripeConnectProvider implements SettlementProvider {
  private readonly log = new Logger('StripeConnectProvider');
  private readonly stripe: Stripe;
  private readonly webhookSecret: string | undefined;

  constructor(secretKey = process.env.STRIPE_SECRET_KEY, webhookSecret = process.env.STRIPE_WEBHOOK_SECRET) {
    if (!secretKey) throw new Error('STRIPE_SECRET_KEY is required for StripeConnectProvider');
    this.stripe = new Stripe(secretKey);
    this.webhookSecret = webhookSecret;
  }

  async createCharge(input: CreateChargeInput): Promise<ChargeResult> {
    const params: Stripe.PaymentIntentCreateParams = {
      amount: input.amountCents,
      currency: input.currency.toLowerCase(),
      automatic_payment_methods: { enabled: true },
      metadata: { orderId: input.orderId },
    };

    // Destination charge — only once the organizer has a connected account (Phase 5 KYC).
    // Until then (e.g. local verification with just the platform key) we create a plain
    // PaymentIntent so the end-to-end saga is testable; the money simply stays on platform.
    if (input.destinationAccountId) {
      params.application_fee_amount = input.applicationFeeCents;
      params.transfer_data = { destination: input.destinationAccountId };
    } else {
      this.log.warn(
        `order ${input.orderId}: no connected account — creating a non-destination PaymentIntent (fee not split)`,
      );
    }

    // Idempotency key = order id (F3): a retried create returns the SAME intent, never a 2nd charge.
    const intent = await this.stripe.paymentIntents.create(params, { idempotencyKey: input.orderId });

    if (!intent.client_secret) throw new Error(`Stripe returned no client_secret for order ${input.orderId}`);
    return { paymentIntentId: intent.id, clientSecret: intent.client_secret };
  }

  // Sales tax via Stripe Tax (ADR-011). Stays inside settlement (HR-1) and is a network call, so
  // the saga invokes it OUTSIDE any DB transaction (HR-4). No address ⇒ no nexus ⇒ no tax.
  // Verified live against Stripe test mode (like createCharge); the Fake path covers unit tests.
  async calculateTax(input: CalculateTaxInput): Promise<TaxResult> {
    if (!input.address?.country || input.taxableAmountCents <= 0) return { taxCents: 0 };

    try {
      const calc = await this.stripe.tax.calculations.create({
        currency: input.currency.toLowerCase(),
        line_items: [
          {
            amount: input.taxableAmountCents,
            reference: input.reference,
            tax_behavior: 'exclusive', // tax is added on top of the ticket price
          },
        ],
        customer_details: {
          address: {
            country: input.address.country,
            postal_code: input.address.postalCode,
            state: input.address.state,
          },
          address_source: 'billing',
        },
      });
      return { taxCents: calc.tax_amount_exclusive, taxCalculationId: calc.id ?? undefined };
    } catch (e) {
      // Never block a sale because tax calculation is unavailable — e.g. Stripe Tax isn't
      // activated on the account, or a transient Tax API error. Degrade to $0 tax and log loudly:
      // the organizer is seller-of-record and remits (ADR-011), and under-collection surfaces via
      // the Phase 5 sales-tax-collected report, not by failing checkout. (Revisit for jurisdictions
      // that require strict at-sale collection.)
      this.log.warn(
        `tax calculation unavailable for ${input.reference}; proceeding with $0 tax: ${(e as Error).message}`,
      );
      return { taxCents: 0 };
    }
  }

  verifyWebhook(rawBody: Buffer | string, signature: string | undefined): SettlementEvent {
    if (!this.webhookSecret) throw new Error('STRIPE_WEBHOOK_SECRET is required to verify webhooks');
    if (!signature) throw new Error('missing Stripe-Signature header');

    // Throws on a bad/forged signature — the controller turns that into a 400 (F6 boundary).
    const event = this.stripe.webhooks.constructEvent(rawBody, signature, this.webhookSecret);

    // Chargeback raised/updated (charge.dispute.*). Matched to our payment by the payment intent.
    if (event.type.startsWith('charge.dispute.')) {
      const d = event.data.object as Stripe.Dispute;
      return {
        id: event.id,
        type: 'dispute_updated',
        rawType: event.type,
        paymentIntentId: piId(d.payment_intent),
        dispute: {
          id: d.id,
          paymentIntentId: piId(d.payment_intent),
          amountCents: d.amount,
          currency: d.currency,
          status: mapDisputeStatus(d.status),
          reason: d.reason ?? undefined,
          evidenceDueBy: isoFromUnix(d.evidence_details?.due_by),
        },
      };
    }

    // Payout to an organizer's bank (payout.*) — a Connect event on their connected account
    // (event.account), mirrored so organizers can see when/how much.
    if (event.type.startsWith('payout.')) {
      const p = event.data.object as Stripe.Payout;
      return {
        id: event.id,
        type: 'payout_updated',
        rawType: event.type,
        connectedAccountId: event.account ?? undefined,
        payout: {
          id: p.id,
          amountCents: p.amount,
          currency: p.currency,
          status: mapPayoutStatus(p.status),
          arrivalDate: isoFromUnix(p.arrival_date),
        },
      };
    }

    // Refund settled/updated (F10) — reconcile our refund + order state (covers dashboard-issued
    // refunds too). amount_refunded is cumulative across all refunds on the charge.
    if (event.type === 'charge.refunded') {
      const charge = event.data.object as Stripe.Charge;
      return {
        id: event.id,
        type: 'charge_refunded',
        rawType: event.type,
        paymentIntentId: typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.payment_intent?.id,
        refund: {
          amountRefundedCents: charge.amount_refunded,
          refundId: charge.refunds?.data?.[0]?.id,
        },
      };
    }

    // Connect KYC status changes (Phase 5) — sync charges_enabled off this, not a poll.
    if (event.type === 'account.updated') {
      const acct = event.data.object as Stripe.Account;
      return {
        id: event.id,
        type: 'account_updated',
        rawType: event.type,
        account: {
          id: acct.id,
          chargesEnabled: acct.charges_enabled ?? false,
          payoutsEnabled: acct.payouts_enabled ?? false,
          detailsSubmitted: acct.details_submitted ?? false,
        },
      };
    }

    const type: SettlementEventType =
      event.type === 'payment_intent.succeeded'
        ? 'payment_succeeded'
        : event.type === 'payment_intent.payment_failed'
          ? 'payment_failed'
          : 'unhandled';

    const pi = event.data.object as Stripe.PaymentIntent;
    return {
      id: event.id,
      type,
      rawType: event.type,
      paymentIntentId: type === 'unhandled' ? undefined : pi.id,
      amountCents: type === 'unhandled' ? undefined : pi.amount,
    };
  }

  // ── Connect onboarding (Phase 5 KYC) ─────────────────────────────────────────────────────
  // Express accounts: Stripe hosts the KYC flow and owns the PII; we hold only the account id
  // and its capability flags. onboardOrganizer in the §8 interface is realized by these calls.

  async createConnectAccount(input: CreateConnectAccountInput): Promise<{ accountId: string }> {
    const account = await this.stripe.accounts.create({
      type: 'express',
      country: input.country ?? 'US',
      email: input.email,
      metadata: { orgId: input.orgId }, // trace a connected account back to our tenant
      capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
    });
    return { accountId: account.id };
  }

  async createAccountOnboardingLink(input: OnboardingLinkInput): Promise<{ url: string }> {
    const link = await this.stripe.accountLinks.create({
      account: input.accountId,
      return_url: input.returnUrl,
      refresh_url: input.refreshUrl,
      type: 'account_onboarding',
    });
    return { url: link.url };
  }

  async getAccountStatus(accountId: string): Promise<ConnectAccountStatus> {
    const acct = await this.stripe.accounts.retrieve(accountId);
    return {
      chargesEnabled: acct.charges_enabled ?? false,
      payoutsEnabled: acct.payouts_enabled ?? false,
      detailsSubmitted: acct.details_submitted ?? false,
    };
  }

  // Total balance (available + pending) on the connected account, summed across currencies in
  // minor units. Read on the connected account via the Stripe-Account header. Used as the
  // money-safety guard before an admin resets the Connect account (Phase 6).
  async getAccountBalanceCents(accountId: string): Promise<number> {
    const bal = await this.stripe.balance.retrieve({ stripeAccount: accountId });
    const sum = (rows: { amount: number }[] | undefined) =>
      (rows ?? []).reduce((a, r) => a + r.amount, 0);
    return sum(bal.available) + sum(bal.pending);
  }

  // Refund (F10). reverse_transfer + refund_application_fee unwind the destination charge: the
  // organizer's transfer and the platform fee are clawed back proportionally to the refund amount.
  // Idempotency key = order id (+ amount) so a retry never issues a second refund. Our free-text
  // `reason` is stored on our refund row, not sent (Stripe's reason is a fixed 3-value enum).
  async issueRefund(input: IssueRefundInput): Promise<RefundResult> {
    const refund = await this.stripe.refunds.create(
      {
        payment_intent: input.paymentIntentId,
        amount: input.amountCents,
        refund_application_fee: true,
        reverse_transfer: true,
      },
      { idempotencyKey: `refund_${input.orderId}_${input.amountCents}` },
    );
    return { refundId: refund.id, status: mapRefundStatus(refund.status), amountCents: refund.amount };
  }

  // Reconciliation safety-net (9.6) — the current truth of a payment intent, read straight from
  // Stripe, to recover an order whose succeeded webhook was lost.
  async retrievePaymentIntent(paymentIntentId: string): Promise<PaymentIntentState> {
    const pi = await this.stripe.paymentIntents.retrieve(paymentIntentId);
    return { paymentIntentId, status: mapPaymentIntentStatus(pi.status), amountCents: pi.amount };
  }
}

// Map Stripe's payment-intent status to our provider-neutral value. Only 'succeeded' finalizes an
// order; the requires_* in-flight states collapse to 'requires_action' (not yet paid).
function mapPaymentIntentStatus(status: Stripe.PaymentIntent.Status): PaymentIntentStatusValue {
  switch (status) {
    case 'succeeded':
      return 'succeeded';
    case 'processing':
      return 'processing';
    case 'canceled':
      return 'canceled';
    case 'requires_payment_method':
    case 'requires_confirmation':
    case 'requires_action':
    case 'requires_capture':
      return 'requires_action';
    default:
      return 'other';
  }
}
