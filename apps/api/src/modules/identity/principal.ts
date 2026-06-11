// The authenticated caller, with permissions pre-resolved per organization. Built at auth
// time (authz.service.buildPrincipal) and attached to the request.
export interface Principal {
  userId: string;
  email: string;
  /** A platform admin bypasses org scoping (spans all tenants). */
  isPlatformAdmin: boolean;
  /** orgId → permission keys the user holds within that org. */
  memberships: Record<string, string[]>;
}

// Authorization decision: does the principal hold `permission`, in `orgId` for org-scoped
// checks? Tests permissions, never role names (INV-6). Org-scoped permissions REQUIRE an
// org context, which enforces tenant isolation (INV-3) — no org id ⇒ denied.
export function can(principal: Principal, permission: string, orgId?: string): boolean {
  if (principal.isPlatformAdmin) return true;
  if (!orgId) return false;
  const perms = principal.memberships[orgId];
  return Array.isArray(perms) && perms.includes(permission);
}
