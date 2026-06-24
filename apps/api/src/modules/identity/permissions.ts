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
  CONNECT_RESET: 'connect:reset', // admin reset/repoint of a stuck Connect account (balance-guarded)
  AUDIT_VIEW: 'audit:view', // read the append-only audit log (INV-9)
  MAINTENANCE: 'platform:maintenance', // global kill switch — halt all new holds/orders (Phase 9.6)
  // Dead-letter queue ops (Phase 9.6). VIEW lists exhausted money/delivery jobs; REPLAY re-enqueues
  // one through the transactional outbox. PLATFORM-scoped — platform.admin only.
  DLQ_VIEW: 'dlq:view',
  DLQ_REPLAY: 'dlq:replay',
  // Customer-support surface (Phase 6, ADR-012). PLATFORM-scoped — held by support.agent (and
  // platform.admin). LOOKUP reads orders/buyers across tenants (PII); REFUND issues a refund on
  // any order; REISSUE re-delivers tickets/receipt; IMPERSONATE opens a time-boxed buyer/organizer
  // impersonation. All support actions are audit-logged (INV-9).
  SUPPORT_LOOKUP: 'support:lookup',
  SUPPORT_REFUND: 'support:refund',
  SUPPORT_REISSUE: 'support:reissue',
  SUPPORT_IMPERSONATE: 'support:impersonate',
  // GDPR/CCPA data-subject requests (Phase 6, ADR-012). EXPORT assembles a user's PII across
  // contexts; ERASE anonymizes in place (financial rows stay, de-identified). Erasure is the more
  // destructive right — held by platform.admin only; export is available to support agents.
  PII_EXPORT: 'pii:export',
  PII_ERASE: 'pii:erase',
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];
