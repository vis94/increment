import { Topbar, PageBody } from '../../_components/StudioShell';
import { ComingSoon } from '../../_components/ComingSoon';

export const dynamic = 'force-dynamic';

export default function AnalyticsPage() {
  return (
    <>
      <Topbar title="Analytics" />
      <PageBody>
        <ComingSoon
          title="Advanced analytics"
          blurb="Revenue time-series, conversion funnel, traffic sources, and demographics. The data is already being collected — the dashboards land in v2."
        />
      </PageBody>
    </>
  );
}
