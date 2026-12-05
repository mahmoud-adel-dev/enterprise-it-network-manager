'use server';

import { revalidatePath } from 'next/cache';
import { db } from '@/server/db';
import * as schema from '@/server/db/schema';
import { eq } from 'drizzle-orm';
import {
  getStoredAdPassword,
  syncAdComputers,
  testAdConnection,
} from '@/server/services/ad';
import { encryptAdPassword } from '@/server/services/ad-crypto';
import {
  buildLdapEndpoint,
  domainToBaseDn,
  isIpv4Address,
} from '@/lib/ad-config-helpers';
import { getSession } from '@/server/auth/session';
import { hasPermission } from '@/server/auth/rbac';
import { auditAction } from '@/server/services/audit';

export interface AdConfigActionResult {
  success: boolean;
  error?: string;
  message?: string;
  discoveredBaseDn?: string;
  discoveredDomainFqdn?: string;
}

const AD_PASSWORD_SETTING_KEY = 'ad.service_account_password';

function resolveAdInputs(formData: FormData) {
  const enabled = formData.get('enabled') === 'on';
  const useLdaps = formData.get('useLdaps') === 'on';
  const domainOrIp = String(formData.get('domainOrIp') ?? '').trim();
  const username = String(formData.get('username') ?? '').trim();
  const password = String(formData.get('password') ?? '');
  const customDomainFqdn = String(formData.get('domainFqdn') ?? '').trim();
  const customLdapEndpoint = String(formData.get('ldapEndpoint') ?? '').trim();
  const customBaseDn = String(formData.get('baseDn') ?? '').trim();
  const computerOu = String(formData.get('computerOu') ?? '').trim() || null;

  const targetHost = domainOrIp || customDomainFqdn;
  const domainFqdn = customDomainFqdn || targetHost;
  const ldapEndpoint = customLdapEndpoint
    ? buildLdapEndpoint(customLdapEndpoint, useLdaps)
    : buildLdapEndpoint(targetHost, useLdaps);
  const derivedBaseDn =
    customBaseDn ||
    domainToBaseDn(domainFqdn) ||
    domainToBaseDn(targetHost) ||
    '';

  return {
    enabled,
    useLdaps,
    domainOrIp,
    domainFqdn,
    ldapEndpoint,
    baseDn: derivedBaseDn,
    computerOu,
    username,
    password,
  };
}

export async function saveAdConfig(formData: FormData): Promise<AdConfigActionResult> {
  const session = await getSession();
  if (!session || !(await hasPermission(session.userId, 'domain.manage'))) {
    return { success: false, error: 'Unauthorized.' };
  }

  const input = resolveAdInputs(formData);
  if (!input.domainOrIp && !input.ldapEndpoint) {
    return { success: false, error: 'Please enter a Domain Name or Domain Controller IP.' };
  }
  if (!input.username) {
    return { success: false, error: 'Please enter the Administrator username.' };
  }

  const existing = await db
    .select()
    .from(schema.adConfiguration)
    .where(eq(schema.adConfiguration.id, 'singleton'))
    .get();

  const existingPassword = await getStoredAdPassword();
  const effectivePassword = input.password || existingPassword || '';
  if (!effectivePassword) {
    return { success: false, error: 'Please enter the Administrator password.' };
  }

  let finalBaseDn = input.baseDn;
  let finalDomainFqdn = input.domainFqdn;
  let verifiedAt: Date | null = existing?.connectionVerifiedAt ?? null;

  // If user entered an IP (so Base DN isn't known yet) or requested verification, probe RootDSE when reachable
  if (!finalBaseDn || isIpv4Address(finalDomainFqdn)) {
    const probe = await testAdConnection({
      ldapEndpoint: input.ldapEndpoint,
      username: input.username,
      password: effectivePassword,
      domainFqdn: finalDomainFqdn,
      baseDn: finalBaseDn || null,
    });
    if (probe.success) {
      verifiedAt = new Date();
      if (probe.discoveredBaseDn) finalBaseDn = probe.discoveredBaseDn;
      if (probe.discoveredDomainFqdn) finalDomainFqdn = probe.discoveredDomainFqdn;
    }
  }

  if (existing) {
    await db
      .update(schema.adConfiguration)
      .set({
        enabled: input.enabled,
        domainFqdn: finalDomainFqdn,
        ldapEndpoint: input.ldapEndpoint,
        useLdaps: input.useLdaps,
        baseDn: finalBaseDn || null,
        computerOu: input.computerOu,
        serviceAccountUsername: input.username,
        connectionVerifiedAt: verifiedAt,
        updatedAt: new Date(),
      })
      .where(eq(schema.adConfiguration.id, 'singleton'));
  } else {
    await db.insert(schema.adConfiguration).values({
      id: 'singleton',
      enabled: input.enabled,
      domainFqdn: finalDomainFqdn,
      ldapEndpoint: input.ldapEndpoint,
      useLdaps: input.useLdaps,
      baseDn: finalBaseDn || null,
      computerOu: input.computerOu,
      serviceAccountUsername: input.username,
      connectionVerifiedAt: verifiedAt,
    });
  }

  if (input.password) {
    const encrypted = encryptAdPassword(input.password);
    const existingSecret = await db
      .select({ key: schema.appSettings.key })
      .from(schema.appSettings)
      .where(eq(schema.appSettings.key, AD_PASSWORD_SETTING_KEY))
      .get();

    if (existingSecret) {
      await db
        .update(schema.appSettings)
        .set({
          value: encrypted,
          description: 'Encrypted Active Directory administrator credential',
          updatedAt: new Date(),
          updatedBy: session.userId,
        })
        .where(eq(schema.appSettings.key, AD_PASSWORD_SETTING_KEY));
    } else {
      await db.insert(schema.appSettings).values({
        key: AD_PASSWORD_SETTING_KEY,
        value: encrypted,
        description: 'Encrypted Active Directory administrator credential',
        updatedBy: session.userId,
      });
    }
  }

  await auditAction({
    action: 'AD_CONFIG_UPDATED',
    userId: session.userId,
    usernameSnapshot: session.username,
    success: true,
    metadata: {
      domainFqdn: finalDomainFqdn,
      ldapEndpoint: input.ldapEndpoint,
      enabled: input.enabled,
    },
  });

  revalidatePath('/active-directory');
  revalidatePath('/active-directory/configuration');
  return {
    success: true,
    discoveredBaseDn: finalBaseDn || undefined,
    discoveredDomainFqdn: finalDomainFqdn || undefined,
  };
}

export async function testAdConnectionAction(formData: FormData): Promise<AdConfigActionResult> {
  const session = await getSession();
  if (!session || !(await hasPermission(session.userId, 'domain.manage'))) {
    return { success: false, error: 'Unauthorized.' };
  }

  const input = resolveAdInputs(formData);
  if (!input.ldapEndpoint || !input.username) {
    return { success: false, error: 'Enter Domain/IP and Administrator username first.' };
  }

  const effectivePassword = input.password || (await getStoredAdPassword()) || '';
  if (!effectivePassword) {
    return { success: false, error: 'Enter the Administrator password to test connection.' };
  }

  const result = await testAdConnection({
    ldapEndpoint: input.ldapEndpoint,
    username: input.username,
    password: effectivePassword,
    domainFqdn: input.domainFqdn,
    baseDn: input.baseDn || null,
  });

  if (!result.success) {
    return { success: false, error: result.error || 'Failed to connect to Domain Controller.' };
  }

  // Update verified timestamp if config already exists
  await db
    .update(schema.adConfiguration)
    .set({
      connectionVerifiedAt: new Date(),
      ...(result.discoveredBaseDn ? { baseDn: result.discoveredBaseDn } : {}),
      ...(result.discoveredDomainFqdn ? { domainFqdn: result.discoveredDomainFqdn } : {}),
      updatedAt: new Date(),
    })
    .where(eq(schema.adConfiguration.id, 'singleton'));

  revalidatePath('/active-directory/configuration');
  return {
    success: true,
    discoveredBaseDn: result.discoveredBaseDn,
    discoveredDomainFqdn: result.discoveredDomainFqdn,
  };
}

export async function triggerAdSync() {
  const session = await getSession();
  if (!session || !(await hasPermission(session.userId, 'domain.manage'))) {
    throw new Error('Unauthorized');
  }

  try {
    const result = await syncAdComputers();

    await auditAction({
      action: 'AD_SYNC_TRIGGERED',
      userId: session.userId,
      usernameSnapshot: session.username,
      success: true,
      metadata: result,
    });

    revalidatePath('/active-directory');
    revalidatePath('/active-directory/computers');
    revalidatePath('/active-directory/configuration');
    return { success: true, result };
  } catch (error: unknown) {
    const errorMsg = error instanceof Error ? error.message : 'Unknown error';
    await auditAction({
      action: 'AD_SYNC_TRIGGERED',
      userId: session.userId,
      usernameSnapshot: session.username,
      success: false,
      metadata: { error: errorMsg },
    });
    throw new Error(`Sync failed: ${errorMsg}`);
  }
}
