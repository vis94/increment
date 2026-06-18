import { SetupNotice } from '@/components/SetupNotice';
import { isClerkConfigured } from '@/lib/clerk';
import { AdminConsole } from './AdminConsole';

// Platform-admin console (Phase 6, ADR-012). Server gate mounts the Clerk-dependent client UI only
// when Clerk is configured; the client checks isPlatformAdmin and the API enforces the real authz
// (platform-scoped permissions) on every call — a non-admin gets 403s even if they reach the page.
export const dynamic = 'force-dynamic';

export default function AdminPage() {
  if (!isClerkConfigured()) return <SetupNotice />;
  return <AdminConsole />;
}
