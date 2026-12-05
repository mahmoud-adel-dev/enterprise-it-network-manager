import { getAnalyticsData } from '@/server/services/analytics';
import { AnalyticsView } from './analytics-view';

export const metadata = {
  title: 'Analytics & Visual Telemetry — Endpoint Manager',
  description: 'Live scan analytics, per-VLAN IP allocation matrix, and domain security posture',
};

export const dynamic = 'force-dynamic';

export default async function AnalyticsPage({
  searchParams,
}: {
  searchParams: Promise<{ scan?: string }>;
}) {
  const params = await searchParams;
  const data = await getAnalyticsData(params.scan);
  return <AnalyticsView data={data} />;
}
