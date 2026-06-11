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
        'HR-1: the Stripe SDK may be imported ONLY inside the settlement module. ' +
        'Everything else goes through the SettlementProvider interface.',
      from: { pathNot: 'apps/api/src/modules/settlement(/|$)' },
      to: { path: 'node_modules/stripe/' },
    },
    {
      name: 'clerk-only-in-identity',
      severity: 'error',
      comment:
        'HR-7: the Clerk SDK may be imported ONLY inside the identity module. ' +
        'Authorization decisions are made by our RBAC, not the auth provider.',
      from: { pathNot: 'apps/api/src/modules/identity(/|$)' },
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
