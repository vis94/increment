import { Topbar, PageBody } from '../../_components/StudioShell';
import { ReportingClient } from '../../_components/ReportingClient';

export const dynamic = 'force-dynamic';

export default async function ReportingPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  return (
    <>
      <Topbar title="Reporting" />
      <PageBody>
        <ReportingClient orgId={orgId} />
      </PageBody>
    </>
  );
}
