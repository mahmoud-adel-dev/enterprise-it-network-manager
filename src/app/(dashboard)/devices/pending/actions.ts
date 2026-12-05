'use server';

import { revalidatePath } from 'next/cache';
import { approveDevice, getDevice, rejectDevice } from '@/server/repositories/devices';
import { invalidateAgentAuthCache } from '@/server/auth/agent-auth';
import { getSession } from '@/server/auth/session';
import { hasPermission } from '@/server/auth/rbac';
import { auditAction } from '@/server/services/audit';

export async function approveDeviceAction(deviceId: string, _userId: string): Promise<void> {
  const session = await getSession();
  if (!session || !(await hasPermission(session.userId, 'devices.approve'))) throw new Error('Forbidden');
  await approveDevice(deviceId, session.userId);
  await auditAction({
    action: 'DEVICE_APPROVED',
    userId: session.userId,
    resourceType: 'DEVICE',
    resourceId: deviceId,
    success: true,
  });
  revalidatePath('/devices/pending');
  revalidatePath('/devices');
  revalidatePath('/dashboard');
}

export async function rejectDeviceAction(deviceId: string): Promise<void> {
  const session = await getSession();
  if (!session || !(await hasPermission(session.userId, 'devices.approve'))) throw new Error('Forbidden');
  const existing = await getDevice(deviceId);
  await rejectDevice(deviceId);
  invalidateAgentAuthCache(existing?.agentId ?? undefined);
  await auditAction({
    action: 'DEVICE_REJECTED',
    userId: session.userId,
    resourceType: 'DEVICE',
    resourceId: deviceId,
    success: true,
  });
  revalidatePath('/devices/pending');
  revalidatePath('/devices');
}

export async function quarantineDeviceAction(deviceId: string, _userId: string): Promise<void> {
  throw new Error('Isolation is disabled in the safety-review build.');
}
