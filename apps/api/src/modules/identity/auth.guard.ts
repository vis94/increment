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
import type { Principal } from './principal';

export interface RequestWithPrincipal extends Request {
  principal?: Principal;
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
    let identity;
    try {
      identity = await this.idp.verifySession(token);
    } catch {
      throw new UnauthorizedException('invalid session');
    }

    const user = await resolveUserFromIdentity(this.db, identity);
    req.principal = await buildPrincipal(this.db, user);
    return true;
  }
}
