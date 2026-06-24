// The auth provider seam (ADR-008). It does authN ONLY — verifies a session and returns
// the external identity. Authorization (RBAC) is ours (§4.1), never delegated here.

export interface ExternalIdentity {
  /** The provider's stable user id (e.g. the Clerk user id). Stored as users.external_auth_id. */
  externalAuthId: string;
  /** Primary email; normalized by us before use (§4.2 — the buyer anchor). */
  email: string;
  name?: string;
  /** Whether the provider account has 2FA enabled. Drives MFA enforcement for privileged roles
   *  (9.6). Optional because not every provider/path reports it (treated as false when absent). */
  mfaEnabled?: boolean;
}

export interface IdentityProvider {
  /** Verify a session token / JWT and return the external identity, or throw if invalid. */
  verifySession(token: string): Promise<ExternalIdentity>;
}

export const IDENTITY_PROVIDER = Symbol('IDENTITY_PROVIDER');
