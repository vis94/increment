// The permission catalog — typed constants. Authorization checks test THESE capabilities,
// never role names (INV-6). Adding an organizer tier later is data (a role + these keys),
// not code. Grows as features land (§11 deferred item).
export const PERMISSIONS = {
  EVENT_CREATE: 'event:create',
  EVENT_PUBLISH: 'event:publish',
  EVENT_CANCEL: 'event:cancel', // cancel an event → bulk-refund buyers (Phase 5)
  EVENT_VIEW: 'event:view',
  ORDER_VIEW: 'order:view',
  PAYOUT_VIEW: 'payout:view',
  TICKET_SCAN: 'ticket:scan',
  ORG_MANAGE_MEMBERS: 'org:manage_members',
  // Connect onboarding (Phase 5). MANAGE starts/refreshes Stripe KYC; VIEW reads payout status.
  CONNECT_MANAGE: 'connect:manage',
  CONNECT_VIEW: 'connect:view',
  // Refunds (Phase 5). ISSUE refunds an order; VIEW reads refund history.
  REFUND_ISSUE: 'refund:issue',
  REFUND_VIEW: 'refund:view',
  // Platform-admin & trust tooling (Phase 6, ADR-012). PLATFORM-scoped — granted only to
  // platform.admin, never to org roles, so an organizer can never suspend itself or read the
  // cross-tenant audit log. The guard still checks the permission, not the role name (INV-6).
  ORG_VIEW_ALL: 'org:view_all', // cross-tenant org lookup/listing in the admin console
  ORG_CREATE: 'org:create', // admin-initiated org creation + owner invite (white-glove onboarding)
  ORG_SUSPEND: 'org:suspend', // suspend/unsuspend an org (halts its selling)
  ORG_FEE_OVERRIDE: 'org:fee_override', // admin override of an org's platform fee config
  AUDIT_VIEW: 'audit:view', // read the append-only audit log (INV-9)
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];
