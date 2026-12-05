import { db } from '@/server/db';
import * as schema from '@/server/db/schema';
import { eq } from 'drizzle-orm';
import { hasStoredAdPassword } from '@/server/services/ad';
import { extractHostFromEndpoint } from '@/lib/ad-config-helpers';
import { AdConfigForm } from './ad-config-form';

export const metadata = { title: 'AD Configuration — Endpoint Manager' };

export const dynamic = 'force-dynamic';

export default async function AdConfigurationPage() {
  const config = await db
    .select()
    .from(schema.adConfiguration)
    .where(eq(schema.adConfiguration.id, 'singleton'))
    .get();

  const hasPassword = await hasStoredAdPassword();
  const hostFromEndpoint = extractHostFromEndpoint(config?.ldapEndpoint);
  const domainOrIp = hostFromEndpoint || config?.domainFqdn || '';

  return (
    <AdConfigForm
      initialConfig={{
        enabled: config?.enabled ?? true,
        domainOrIp,
        domainFqdn: config?.domainFqdn ?? '',
        ldapEndpoint: config?.ldapEndpoint ?? '',
        useLdaps: config?.useLdaps ?? false,
        baseDn: config?.baseDn ?? '',
        computerOu: config?.computerOu ?? '',
        username: config?.serviceAccountUsername ?? '',
        connectionVerifiedAt: config?.connectionVerifiedAt
          ? config.connectionVerifiedAt.toISOString()
          : null,
        hasPassword,
      }}
    />
  );
}
