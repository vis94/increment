import { SetupNotice } from '@/components/SetupNotice';
import { isClerkConfigured } from '@/lib/clerk';
import { StudioSidebar } from '../_components/StudioShell';

export const dynamic = 'force-dynamic';

// Org-scoped Studio shell. The sidebar lives here so it persists across section navigation (no
// remount / no /me refetch); each section page renders its own <Topbar> + <PageBody>.
export default async function OrgLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ orgId: string }>;
}) {
  if (!isClerkConfigured()) return <SetupNotice />;
  const { orgId } = await params;
  return (
    <div className="flex min-h-screen">
      <StudioSidebar orgId={orgId} />
      <main className="flex min-w-0 flex-1 flex-col">{children}</main>
    </div>
  );
}
