import { PERMISSIONS, type Permission } from './permissions';

// v1 seed roles (§4.1). New organizer tiers (org.manager, org.staff, org.scanner, …) are
// added here later as pure data — no code change, because code checks permissions (INV-6).
export const ROLE = {
  PLATFORM_ADMIN: 'platform.admin',
  SUPPORT_AGENT: 'support.agent',
  ORG_OWNER: 'org.owner',
  ORG_MANAGER: 'org.manager',
  ORG_STAFF: 'org.staff',
  ORG_SCANNER: 'org.scanner',
} as const;

// Org roles an owner may invite a teammate into (Phase 6 team management). The owner role is
// reserved for the founding member / admin-initiated onboarding, not a self-serve staff invite.
export const INVITABLE_ORG_ROLES: string[] = [ROLE.ORG_MANAGER, ROLE.ORG_STAFF, ROLE.ORG_SCANNER];

export interface RoleDefinition {
  key: string;
  name: string;
  scope: 'PLATFORM' | 'ORG';
  permissions: Permission[];
}

export const ROLE_DEFINITIONS: RoleDefinition[] = [
  {
    key: ROLE.PLATFORM_ADMIN,
    name: 'Platform Admin',
    scope: 'PLATFORM',
    permissions: Object.values(PERMISSIONS),
  },
  {
    // Customer-support agent (Phase 6, ADR-012) — a PLATFORM-scoped operational role (NOT an org
    // member, NOT a super-admin). Acts on any tenant only through the /support surface: look up
    // orders/buyers, issue refunds, re-deliver tickets, and impersonate (time-boxed, audit-logged).
    // No org suspension / fee / onboarding powers — those stay platform.admin-only.
    key: ROLE.SUPPORT_AGENT,
    name: 'Support Agent',
    scope: 'PLATFORM',
    permissions: [
      PERMISSIONS.SUPPORT_LOOKUP,
      PERMISSIONS.SUPPORT_REFUND,
      PERMISSIONS.SUPPORT_REISSUE,
      PERMISSIONS.SUPPORT_IMPERSONATE,
      PERMISSIONS.PII_EXPORT, // DSAR export; erasure (pii:erase) stays platform.admin-only
    ],
  },
  {
    key: ROLE.ORG_OWNER,
    name: 'Organization Owner',
    scope: 'ORG',
    permissions: [
      PERMISSIONS.EVENT_CREATE,
      PERMISSIONS.EVENT_PUBLISH,
      PERMISSIONS.EVENT_CANCEL,
      PERMISSIONS.EVENT_VIEW,
      PERMISSIONS.ORDER_VIEW,
      PERMISSIONS.PAYOUT_VIEW,
      PERMISSIONS.TICKET_SCAN,
      PERMISSIONS.ORG_MANAGE_MEMBERS,
      PERMISSIONS.CONNECT_MANAGE,
      PERMISSIONS.CONNECT_VIEW,
      PERMISSIONS.REFUND_ISSUE,
      PERMISSIONS.REFUND_VIEW,
    ],
  },
  {
    // Org manager — runs events day to day: authors/publishes events, views orders & payouts,
    // issues refunds, scans. No member management or Connect/KYC control (owner-only). Pure data.
    key: ROLE.ORG_MANAGER,
    name: 'Organization Manager',
    scope: 'ORG',
    permissions: [
      PERMISSIONS.EVENT_CREATE,
      PERMISSIONS.EVENT_PUBLISH,
      PERMISSIONS.EVENT_CANCEL,
      PERMISSIONS.EVENT_VIEW,
      PERMISSIONS.ORDER_VIEW,
      PERMISSIONS.PAYOUT_VIEW,
      PERMISSIONS.TICKET_SCAN,
      PERMISSIONS.REFUND_ISSUE,
      PERMISSIONS.REFUND_VIEW,
      PERMISSIONS.CONNECT_VIEW,
    ],
  },
  {
    // Org staff — back-office help: read events/orders and scan at the door. No money actions.
    key: ROLE.ORG_STAFF,
    name: 'Organization Staff',
    scope: 'ORG',
    permissions: [PERMISSIONS.EVENT_VIEW, PERMISSIONS.ORDER_VIEW, PERMISSIONS.TICKET_SCAN],
  },
  {
    // Door staff — can scan tickets at the gate, nothing else. Pure data (INV-6): the scan
    // endpoints check the ticket:scan permission, never this role name. Provisioned either as a
    // logged-in membership or, more commonly, via an event-scoped scan access token (ADR-008).
    key: ROLE.ORG_SCANNER,
    name: 'Door Scanner',
    scope: 'ORG',
    permissions: [PERMISSIONS.TICKET_SCAN],
  },
];
