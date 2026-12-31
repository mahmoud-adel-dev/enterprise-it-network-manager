'use server';

import { db } from '@/server/db';
import * as schema from '@/server/db/schema';
import { eq, inArray } from 'drizzle-orm';
import { validateLanScope } from '@/lib/lan-scope';
import { getSession } from '@/server/auth/session';
import { hasPermission } from '@/server/auth/rbac';
import { auditAction } from '@/server/services/audit';
import { runNetworkDiscovery } from '@/server/services/discovery';
import {
  canonicalizeIpv4Cidr,
  detectLocalLanSubnets,
  resolveAllowedDiscoveryCidrs,
} from '@/server/services/local-subnets';
import { revalidatePath } from 'next/cache';

export interface DiscoveryActionResponse {
  success: boolean;
  error?: string;
  runId?: string;
  detectedCidr?: string;
}

export async function triggerScanAction(formData: FormData): Promise<DiscoveryActionResponse> {
  const session = await getSession();
  if (!session || !(await hasPermission(session.userId, 'network.scan'))) {
    return { success: false, error: 'Unauthorized.' };
  }

  if (process.env.DISCOVERY_ENABLED !== 'true') {
    return {
      success: false,
      error: 'Network discovery is disabled. Enable authorized local discovery in Windows Setup or contact your server administrator.',
    };
  }

  const mode = (formData.get('mode') as string)?.trim();
  const rawName = (formData.get('name') as string)?.trim();
  const rawCidr = (formData.get('cidr') as string)?.trim();
  const vlanId = (formData.get('vlanId') as string)?.trim() || null;

  let targetCidr = rawCidr;
  let scopeName = rawName;

  if (mode === 'auto' || !targetCidr || targetCidr.toUpperCase() === 'AUTO') {
    const detected = detectLocalLanSubnets();
    if (detected.length === 0) {
      return {
        success: false,
        error: 'Could not detect any active private IPv4 LAN interface on this server. Please enter a subnet manually.',
      };
    }
    const primary = detected[0]!;
    targetCidr = primary.cidr;
    if (!scopeName) {
      scopeName = `Auto-Discovery (${primary.interfaceName} — ${primary.cidr})`;
    }
  } else {
    const canonical = canonicalizeIpv4Cidr(targetCidr);
    if (canonical) {
      targetCidr = canonical;
    }
  }

  if (!scopeName || !targetCidr) {
    return { success: false, error: 'Scope name and CIDR subnet are required.' };
  }

  const allowedCidrs = resolveAllowedDiscoveryCidrs();
  const scopeError = validateLanScope(targetCidr, allowedCidrs);
  if (scopeError) {
    return { success: false, error: scopeError };
  }

  try {
    const run = db.transaction(
      (tx) => {
        const active = tx
          .select({ id: schema.discoveryRuns.id })
          .from(schema.discoveryRuns)
          .where(inArray(schema.discoveryRuns.status, ['PENDING', 'RUNNING']))
          .get();
        if (active) throw new Error('A discovery scan is already in progress.');
        const scope = tx
          .insert(schema.networkScopes)
          .values({ name: scopeName, cidr: targetCidr, vlanId, enabled: true, scanIntervalMinutes: 60 })
          .returning({ id: schema.networkScopes.id })
          .get();
        return tx
          .insert(schema.discoveryRuns)
          .values({ scopeId: scope.id, status: 'PENDING', startedAt: new Date() })
          .returning({ id: schema.discoveryRuns.id })
          .get();
      },
      { behavior: 'immediate' }
    );

    await auditAction({
      action: 'NETWORK_SCAN_TRIGGERED',
      userId: session.userId,
      usernameSnapshot: session.username,
      resourceType: 'DISCOVERY_RUN',
      resourceId: run.id,
      metadata: { scopeName, cidr: targetCidr, mode: mode || 'manual' },
    });

    // Fire discovery asynchronously in background
    runNetworkDiscovery(run.id).catch((err) => {
      console.error('[Discovery Background Execution Failed]:', err);
    });

    revalidatePath('/network');
    revalidatePath('/network/discovery');
    return { success: true, runId: run.id, detectedCidr: targetCidr };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Failed to start discovery scan.';
    console.error('Failed to trigger scan:', err);
    return { success: false, error: msg };
  }
}

export async function autoDiscoverLocalNetworkAction(preferredCidr?: string): Promise<DiscoveryActionResponse> {
  const formData = new FormData();
  if (preferredCidr) {
    const detected = detectLocalLanSubnets();
    const match = detected.find((d) => d.cidr === preferredCidr);
    formData.set('mode', 'manual');
    formData.set('cidr', preferredCidr);
    formData.set(
      'name',
      match
        ? `Auto-Discovery (${match.interfaceName} — ${match.cidr})`
        : `Auto-Discovery (${preferredCidr})`
    );
  } else {
    formData.set('mode', 'auto');
  }
  return triggerScanAction(formData);
}

export async function deleteScanAction(runId: string): Promise<DiscoveryActionResponse> {
  const session = await getSession();
  if (!session || !(await hasPermission(session.userId, 'network.manage'))) {
    return { success: false, error: 'Unauthorized.' };
  }

  const run = db.select().from(schema.discoveryRuns).where(eq(schema.discoveryRuns.id, runId)).get();
  if (!run || ['PENDING', 'RUNNING'].includes(run.status)) {
    return { success: false, error: 'Cannot delete an active or missing scan.' };
  }
  await db.delete(schema.discoveryRuns).where(eq(schema.discoveryRuns.id, runId));

  await auditAction({
    action: 'DISCOVERY_RUN_DELETED',
    userId: session.userId,
    usernameSnapshot: session.username,
    resourceType: 'DISCOVERY_RUN',
    resourceId: runId,
  });

  revalidatePath('/network');
  revalidatePath('/network/discovery');
  return { success: true };
}
