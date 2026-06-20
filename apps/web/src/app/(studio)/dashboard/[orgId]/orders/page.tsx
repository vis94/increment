import { Topbar, PageBody } from '../../_components/StudioShell';
import { OrdersClient } from '../../_components/OrdersClient';

export const dynamic = 'force-dynamic';

export default async function OrdersPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  return (
    <>
      <Topbar title="Orders & support" />
      <PageBody>
        <OrdersClient orgId={orgId} />
      </PageBody>
    </>
  );
}
