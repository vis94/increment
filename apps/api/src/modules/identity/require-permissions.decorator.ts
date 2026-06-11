import { SetMetadata } from '@nestjs/common';
import type { Permission } from './permissions';

export const PERMISSIONS_KEY = 'required_permissions';

// Declare the permission(s) a route requires. The PermissionsGuard enforces them against
// the request's org context (route param :orgId / :organizationId) — INV-3/INV-6.
export const RequirePermissions = (...permissions: Permission[]) =>
  SetMetadata(PERMISSIONS_KEY, permissions);
