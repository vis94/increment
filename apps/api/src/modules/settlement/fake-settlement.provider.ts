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
    const obj = (evt.data?.object ?? {}) as Record<string, unknown>;
    const num = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);
    const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

    // charge.dispute.* (chargeback). The fake reads Stripe-ish JSON so tests drive the same path.
    if (rawType.startsWith('charge.dispute.')) {
      const s = str(obj.status);
      const status: DisputeStatusValue =
        s === 'won' ? 'WON' : s === 'lost' ? 'LOST' : s?.includes('under_review') ? 'UNDER_REVIEW' : 'NEEDS_RESPONSE';
      const due = num(obj.evidence_due_by);
      return {
        id: evt.id ?? `evt_fake_${str(obj.id) ?? 'dp'}`,
        type: 'dispute_updated',
        rawType,
        paymentIntentId: str(obj.payment_intent),
        dispute: {
          id: str(obj.id) ?? 'dp_fake',
          paymentIntentId: str(obj.payment_intent),
          amountCents: num(obj.amount) ?? 0,
          currency: str(obj.currency) ?? 'usd',
          status,
          reason: str(obj.reason),
          evidenceDueBy: due ? new Date(due * 1000).toISOString() : undefined,
        },
      };
    }

    // payout.* (Connect payout on the organizer's account — account on the event envelope).
    if (rawType.startsWith('payout.')) {
      const s = str(obj.status);
      const status: PayoutStatusValue =
        s === 'paid' ? 'PAID' : s === 'in_transit' ? 'IN_TRANSIT' : s === 'failed' || s === 'canceled' ? 'FAILED' : 'PENDING';
      const arrival = num(obj.arrival_date);
      return {
        id: evt.id ?? `evt_fake_${str(obj.id) ?? 'po'}`,
        type: 'payout_updated',
        rawType,
        connectedAccountId: str((evt as { account?: unknown }).account),
        payout: {
          id: str(obj.id) ?? 'po_fake',
          amountCents: num(obj.amount) ?? 0,
          currency: str(obj.currency) ?? 'usd',
          status,
          arrivalDate: arrival ? new Date(arrival * 1000).toISOString() : undefined,
        },
      };
    }

    // charge.refunded (refund reconcile). amount_refunded is cumulative on the charge.
    if (rawType === 'charge.refunded') {
      const obj = (evt.data?.object ?? {}) as {
        payment_intent?: string;
        amount_refunded?: number;
        refund_id?: string;
      };
      return {
        id: evt.id ?? `evt_fake_${obj.payment_intent ?? 'charge'}`,
        type: 'charge_refunded',
        rawType,
        paymentIntentId: obj.payment_intent,
        refund: { amountRefundedCents: obj.amount_refunded ?? 0, refundId: obj.refund_id },
      };
    }

    // account.updated (Connect KYC sync). The fake reads the account object verbatim from the
    // JSON body so tests can drive any capability combination through the same code path.
    if (rawType === 'account.updated') {
      const obj = (evt.data?.object ?? {}) as {
        id?: string;
        charges_enabled?: boolean;
        payouts_enabled?: boolean;
        details_submitted?: boolean;
      };
      return {
        id: evt.id ?? `evt_fake_${obj.id ?? 'acct'}`,
        type: 'account_updated',
        rawType,
        account: {
          id: obj.id ?? 'acct_fake',
          chargesEnabled: obj.charges_enabled ?? false,
          payoutsEnabled: obj.payouts_enabled ?? false,
          detailsSubmitted: obj.details_submitted ?? false,
        },
      };
    }

    const type: SettlementEventType =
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

  // ── Connect onboarding (dev/tests) ───────────────────────────────────────────────────────
  // Deterministic, no network. The account id derives from the org id so a re-onboard is stable;
  // the "status" path reports fully enabled so a test that doesn't drive an explicit
  // account.updated webhook can still simulate a cleared org via refreshStatus.

  async createConnectAccount(input: CreateConnectAccountInput): Promise<{ accountId: string }> {
    return { accountId: `acct_fake_${input.orgId}` };
  }

  async createAccountOnboardingLink(input: OnboardingLinkInput): Promise<{ url: string }> {
    return { url: `https://connect.fake.local/onboard/${input.accountId}?return=${encodeURIComponent(input.returnUrl)}` };
  }

  async getAccountStatus(_accountId: string): Promise<ConnectAccountStatus> {
    return { chargesEnabled: true, payoutsEnabled: true, detailsSubmitted: true };
  }

  // Dev/tests: a freshly-faked account holds no balance, so an admin reset is unblocked. A test
  // that needs a non-zero balance overrides this.
  async getAccountBalanceCents(_accountId: string): Promise<number> {
    return 0;
  }

  async issueRefund(input: IssueRefundInput): Promise<RefundResult> {
    // Deterministic + immediately succeeded, so the refund saga runs end-to-end in tests.
    return { refundId: `re_fake_${input.orderId}_${input.amountCents}`, status: 'SUCCEEDED', amountCents: input.amountCents };
  }

  // Reconciliation polling (9.6). Tests set per-PI state via setPaymentIntentState; the default is
  // 'requires_action' (NOT succeeded) so reconciliation never accidentally finalizes an order in
  // dev/other tests just because the fake was asked about a PI.
  private readonly piStates = new Map<string, PaymentIntentState>();
  setPaymentIntentState(state: PaymentIntentState): void {
    this.piStates.set(state.paymentIntentId, state);
  }

  async retrievePaymentIntent(paymentIntentId: string): Promise<PaymentIntentState> {
    return (
      this.piStates.get(paymentIntentId) ?? {
        paymentIntentId,
        status: 'requires_action' as PaymentIntentStatusValue,
        amountCents: null,
      }
    );
  }
}
