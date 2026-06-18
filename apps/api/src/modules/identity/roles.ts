import { PERMISSIONS, type Permission } from './permissions';

// v1 seed roles (§4.1). New organizer tiers (org.manager, org.staff, org.scanner, …) are
// added here later as pure data — no code change, because code checks permissions (INV-6).
export const ROLE = {
  PLATFORM_ADMIN: 'platform.admin',
  ORG_OWNER: 'org.owner',
  ORG_SCANNER: 'org.scanner',
} as const;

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
    // Door staff — can scan tickets at the gate, nothing else. Pure data (INV-6): the scan
    // endpoints check the ticket:scan permission, never this role name. Provisioned either as a
    // logged-in membership or, more commonly, via an event-scoped scan access token (ADR-008).
    key: ROLE.ORG_SCANNER,
    name: 'Door Scanner',
    scope: 'ORG',
    permissions: [PERMISSIONS.TICKET_SCAN],
  },
];
