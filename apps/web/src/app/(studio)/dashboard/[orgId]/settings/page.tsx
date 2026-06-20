import { Topbar, PageBody } from '../../_components/StudioShell';
import { SettingsClient } from '../../_components/SettingsClient';

export const dynamic = 'force-dynamic';

export default async function SettingsPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  return (
    <>
      <Topbar title="Settings" />
      <PageBody>
        <SettingsClient orgId={orgId} />
      </PageBody>
    </>
  );
}
