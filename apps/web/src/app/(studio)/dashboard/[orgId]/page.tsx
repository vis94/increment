import { Topbar, PageBody } from '../_components/StudioShell';
import { OverviewClient } from '../_components/OverviewClient';

export const dynamic = 'force-dynamic';

export default async function OverviewPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  return (
    <>
      <Topbar title="Overview" />
      <PageBody>
        <OverviewClient orgId={orgId} />
      </PageBody>
    </>
  );
}
