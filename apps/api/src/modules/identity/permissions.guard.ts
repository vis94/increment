import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PERMISSIONS_KEY } from './require-permissions.decorator';
import { can, type Principal } from './principal';
import { isMfaEnforced, permissionRequiresMfa } from './mfa';
import type { RequestWithPrincipal } from './auth.guard';

// Enforces @RequirePermissions on a route. Checks PERMISSIONS (not role names — INV-6),
// scoped to the org in the route params (INV-3). Routes with no required permissions pass
// regardless of auth, so public endpoints remain open.
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required =
      this.reflector.getAllAndOverride<string[]>(PERMISSIONS_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];
    if (required.length === 0) return true;

    const req = context.switchToHttp().getRequest<RequestWithPrincipal>();
    const principal: Principal | undefined = req.principal;
    if (!principal) throw new UnauthorizedException();

    const rawOrgId = req.params?.orgId ?? req.params?.organizationId;
    const orgId = typeof rawOrgId === 'string' ? rawOrgId : undefined;
    const allowed = required.every((permission) => can(principal, permission, orgId));
    if (!allowed) throw new ForbiddenException();

    // MFA gate (9.6): once the caller is authorized, a sensitive action additionally requires 2FA.
    // 'mfa_required' is distinguishable so the frontend can prompt enrolment. Off unless enforced.
    if (isMfaEnforced() && !principal.mfaEnabled && required.some(permissionRequiresMfa)) {
      throw new ForbiddenException('mfa_required');
    }
    return true;
  }
}
