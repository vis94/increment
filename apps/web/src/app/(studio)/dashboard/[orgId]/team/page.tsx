import { Topbar, PageBody } from '../../_components/StudioShell';
import { TeamClient } from '../../_components/TeamClient';

export const dynamic = 'force-dynamic';

export default async function TeamPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  return (
    <>
      <Topbar title="Team" />
      <PageBody>
        <TeamClient orgId={orgId} />
      </PageBody>
    </>
  );
}
