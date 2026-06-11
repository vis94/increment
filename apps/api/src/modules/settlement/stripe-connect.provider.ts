import Stripe from 'stripe';
import { Logger } from '@nestjs/common';
import type {
  ChargeResult,
  CreateChargeInput,
  SettlementEvent,
  SettlementProvider,
} from './settlement-provider';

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

  verifyWebhook(rawBody: Buffer | string, signature: string | undefined): SettlementEvent {
    if (!this.webhookSecret) throw new Error('STRIPE_WEBHOOK_SECRET is required to verify webhooks');
    if (!signature) throw new Error('missing Stripe-Signature header');

    // Throws on a bad/forged signature — the controller turns that into a 400 (F6 boundary).
    const event = this.stripe.webhooks.constructEvent(rawBody, signature, this.webhookSecret);

    const type: SettlementEvent['type'] =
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
}
