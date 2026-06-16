// Import-lint enforcing the architecture's module-boundary hard rules (docs/architecture.md §10).
// These are dormant until the relevant SDKs/modules exist, then fail CI on any leak.
module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      comment: 'Circular dependencies between modules indicate a broken boundary.',
      from: {},
      to: { circular: true },
    },
    {
      name: 'stripe-only-in-settlement',
      severity: 'error',
      comment:
        'HR-1: the BACKEND Stripe SDK may be imported ONLY inside the settlement module. ' +
        'Everything else goes through the SettlementProvider interface. (apps/web uses the ' +
        'separate browser packages @stripe/stripe-js / @stripe/react-stripe-js — sanctioned ' +
        'PCI minimization via PaymentElement; they never see the secret key.)',
      from: { path: 'apps/api/', pathNot: 'apps/api/src/modules/settlement(/|$)' },
      to: { path: 'node_modules/stripe/' },
    },
    {
      name: 'kms-only-in-fulfillment',
      severity: 'error',
      comment:
        'HR-8 / ADR-009: the GCP Cloud KMS SDK (which holds the ticket-signing private key) ' +
        'may be imported ONLY inside the fulfillment module. Everything else goes through the ' +
        'TicketSigner interface; the private key never leaves KMS and is never shipped to scanners.',
      from: { path: 'apps/api/', pathNot: 'apps/api/src/modules/fulfillment(/|$)' },
      to: { path: 'node_modules/@google-cloud/kms/' },
    },
    {
      name: 'resend-only-in-notifications',
      severity: 'error',
      comment:
        'The Resend email SDK may be imported ONLY inside the notifications module; everything ' +
        'else enqueues mail through the notifications context (HR-2 boundary).',
      from: { path: 'apps/api/', pathNot: 'apps/api/src/modules/notifications(/|$)' },
      to: { path: 'node_modules/resend/' },
    },
    {
      name: 'clerk-only-in-identity',
      severity: 'error',
      comment:
        'HR-7: in the BACKEND the Clerk SDK may be imported ONLY inside the identity module; ' +
        'authorization decisions are made by our RBAC, not the auth provider. apps/web uses ' +
        '@clerk/nextjs for the login UI/session cookie (ADR-008) — that is authentication ' +
        'chrome, not authorization, and is deliberately allowed.',
      from: { path: 'apps/api/', pathNot: 'apps/api/src/modules/identity(/|$)' },
      to: { path: 'node_modules/@clerk/' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    // No path aliases in use, so no tsConfig needed; dependency-cruiser parses TS directly.
    tsPreCompilationDeps: true,
    // Only lint source; never compiled output (dist legitimately imports the SDKs) or tests.
    exclude: { path: '(^|/)dist(/|$)|\\.test\\.ts$' },
  },
};
