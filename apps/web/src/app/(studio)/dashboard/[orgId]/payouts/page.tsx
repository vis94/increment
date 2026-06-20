import { Topbar, PageBody } from '../../_components/StudioShell';
import { PayoutsClient } from '../../_components/PayoutsClient';

export const dynamic = 'force-dynamic';

export default async function PayoutsPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  return (
    <>
      <Topbar title="Payouts" />
      <PageBody>
        <PayoutsClient orgId={orgId} />
      </PageBody>
    </>
  );
}
