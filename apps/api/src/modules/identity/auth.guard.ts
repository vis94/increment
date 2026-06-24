import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { DB } from '../../db/db.module';
import type { Db } from '../../db/client';
import { IDENTITY_PROVIDER, type IdentityProvider } from './identity-provider';
import { resolveUserFromIdentity } from './identity.service';
import { buildPrincipal } from './authz.service';
import { getUserById } from './org.service';
import { PERMISSIONS } from './permissions';
import { isScanToken, resolveScanToken, type ResolvedScanToken } from './scan-token.service';
import { isImpersonationToken, verifyImpersonationToken } from './impersonation.service';
import type { Principal } from './principal';

export interface RequestWithPrincipal extends Request {
  principal?: Principal;
  /** Set when the request authenticated via an event-scoped scan token (ADR-008). */
  scanToken?: ResolvedScanToken;
}

// Populates request.principal from a verified Bearer session. Anonymous requests pass
// through (principal stays undefined) so public routes work; the PermissionsGuard is what
// rejects when a route actually requires auth/permissions. A present-but-invalid token is
// a hard 401.
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(IDENTITY_PROVIDER) private readonly idp: IdentityProvider,
    @Inject(DB) private readonly db: Db,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<RequestWithPrincipal>();
    const header = req.headers.authorization;
    if (!header) return true;

    const token = header.replace(/^Bearer\s+/i, '');

    // Scan tokens (ADR-008) are a second auth path: an event-scoped bearer (NOT a Clerk cookie)
    // that resolves into a NARROW Principal carrying only ticket:scan for the token's org — so
    // PermissionsGuard / can() work unchanged (INV-6). The token's event scope is attached for
    // the scan controller to check against the route.
    if (isScanToken(token)) {
      const scope = await resolveScanToken(this.db, token);
      if (!scope) throw new UnauthorizedException('invalid scan token');
      req.scanToken = scope;
      req.principal = {
        userId: scope.createdByUserId,
        email: '',
        isPlatformAdmin: false,
        platformPermissions: [],
        memberships: { [scope.organizationId]: [PERMISSIONS.TICKET_SCAN] },
        mfaEnabled: false, // door scanners hold only ticket:scan, which is MFA-exempt
      };
      return true;
    }

    // Support impersonation (ADR-012): a time-boxed signed grant that resolves to the TARGET's
    // principal (no elevated powers), tagged with the acting agent for downstream audit.
    if (isImpersonationToken(token)) {
      const claims = verifyImpersonationToken(token);
      if (!claims) throw new UnauthorizedException('invalid or expired impersonation token');
      const target = await getUserById(this.db, claims.targetUserId);
      if (!target) throw new UnauthorizedException('impersonation target not found');
      const principal = await buildPrincipal(this.db, { id: target.id, email: target.email });
      principal.impersonatorUserId = claims.supportUserId;
      req.principal = principal;
      return true;
    }

    let identity;
    try {
      identity = await this.idp.verifySession(token);
    } catch {
      throw new UnauthorizedException('invalid session');
    }

    const user = await resolveUserFromIdentity(this.db, identity);
    const principal = await buildPrincipal(this.db, user);
    principal.mfaEnabled = identity.mfaEnabled ?? false; // from the verified provider session (9.6)
    req.principal = principal;
    return true;
  }
}
