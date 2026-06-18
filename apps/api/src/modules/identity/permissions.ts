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
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];
