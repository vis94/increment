// The authenticated caller, with permissions pre-resolved per organization. Built at auth
// time (authz.service.buildPrincipal) and attached to the request.
export interface Principal {
  userId: string;
  email: string;
  /** A platform admin bypasses org scoping (spans all tenants). */
  isPlatformAdmin: boolean;
  /**
   * Platform-scoped permission keys from non-admin platform roles (e.g. support.agent). These
   * authorize cross-tenant operational surfaces (the /support, /admin routes) that take no orgId —
   * NOT org-scoped business endpoints, which still require an org membership (INV-3).
   */
  platformPermissions: string[];
  /** orgId → permission keys the user holds within that org. */
  memberships: Record<string, string[]>;
  /** Whether the acting user has 2FA enabled (from the identity provider). Privileged/sensitive
   *  actions require this when MFA enforcement is on (9.6). */
  mfaEnabled: boolean;
  /** Set when the request is an authorized support impersonation — the acting support agent. */
  impersonatorUserId?: string;
}

// Authorization decision: does the principal hold `permission`, in `orgId` for org-scoped
// checks? Tests permissions, never role names (INV-6). Org-scoped permissions REQUIRE an
// org context, which enforces tenant isolation (INV-3) — no org id ⇒ a platform-scoped check.
export function can(principal: Principal, permission: string, orgId?: string): boolean {
  if (principal.isPlatformAdmin) return true;
  if (!orgId) return principal.platformPermissions.includes(permission);
  const perms = principal.memberships[orgId];
  return Array.isArray(perms) && perms.includes(permission);
}
