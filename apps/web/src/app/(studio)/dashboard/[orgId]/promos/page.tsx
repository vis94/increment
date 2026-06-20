import { Topbar, PageBody } from '../../_components/StudioShell';
import { ComingSoon } from '../../_components/ComingSoon';

export const dynamic = 'force-dynamic';

export default function PromosPage() {
  return (
    <>
      <Topbar title="Promos" />
      <PageBody>
        <ComingSoon
          title="Discount codes & promotions"
          blurb="Checkout already accepts promo codes — the management surface to create and track them is coming in v2."
        />
      </PageBody>
    </>
  );
}
