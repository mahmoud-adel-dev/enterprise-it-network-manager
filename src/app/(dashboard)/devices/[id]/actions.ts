'use server';

import { getSession } from '@/server/auth/session';
import { hasPermission } from '@/server/auth/rbac';
import { revalidatePath } from 'next/cache';
import {
  unblockDevice,
  approveDevice,
  rejectDevice,
  getDevice,
} from '@/server/repositories/devices';
import { db } from '@/server/db';
import * as schema from '@/server/db/schema';
import { eq } from 'drizzle-orm';
import { auditAction } from '@/server/services/audit';
import { invalidateAgentAuthCache } from '@/server/auth/agent-auth';
import { isAllowedDiagnosticType } from '@/lib/endpoint-diagnostics';
import { requestEndpointDiagnostic } from '@/server/services/endpoint-diagnostics';

export interface DeviceActionResponse {
  success: boolean;
  error?: string;
  message?: string;
}

/**
 * Isolate device from corporate network (Quarantine).
 * Blocks lateral movement and internet traffic, allowing only management traffic.
 */
export async function isolateDeviceAction(
  deviceId: string,
  reason?: string,
): Promise<DeviceActionResponse> {
  return { success: false, error: 'Isolation is disabled pending Windows firewall recovery tests.' };
}

/**
 * Restore device network access (Remove Quarantine).
 */
export async function restoreDeviceNetworkAction(
  deviceId: string,
): Promise<DeviceActionResponse> {
  return {success:false,error:'Firewall recovery requires the approved independent recovery path; no network changes dispatched.'};
}

/**
 * Block device completely (Revoke credentials and access).
 */
export async function blockDeviceAction(
  deviceId: string,
  reason?: string,
): Promise<DeviceActionResponse> {
  return { success: false, error: 'Blocking is disabled pending remote recovery tests.' };
}

/**
 * Unblock / Approve device access.
 */
export async function unblockDeviceAction(
  deviceId: string,
): Promise<DeviceActionResponse> {
  const session = await getSession();
  if (!session || !(await hasPermission(session.userId, 'devices.manage'))) return { success: false, error: 'Unauthorized.' };

  const device = await getDevice(deviceId);
  if (!device) return { success: false, error: 'Device not found.' };

  try {
    await unblockDevice(deviceId);

    await auditAction({
      action: 'DEVICE_UNBLOCKED',
      userId: session.userId,
      usernameSnapshot: session.username,
      resourceType: 'DEVICE',
      resourceId: deviceId,
      metadata: {
        hostname: device.hostname,
        ipAddress: device.ipAddress,
      },
    });

    revalidatePath('/devices');
    revalidatePath(`/devices/${deviceId}`);
    return {
      success: true,
      message: `Device ${device.hostname} has been unblocked and approved.`,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Failed to unblock device.';
    return { success: false, error: msg };
  }
}

/**
 * Approve pending device.
 */
export async function approveDeviceAction(
  deviceId: string,
): Promise<DeviceActionResponse> {
  const session = await getSession();
  if (!session || !(await hasPermission(session.userId, 'devices.approve'))) return { success: false, error: 'Unauthorized.' };

  const device = await getDevice(deviceId);
  if (!device) return { success: false, error: 'Device not found.' };

  try {
    await approveDevice(deviceId, session.userId);

    await auditAction({
      action: 'DEVICE_APPROVED',
      userId: session.userId,
      usernameSnapshot: session.username,
      resourceType: 'DEVICE',
      resourceId: deviceId,
      metadata: { hostname: device.hostname },
    });

    revalidatePath('/devices');
    revalidatePath(`/devices/${deviceId}`);
    return { success: true, message: `Device ${device.hostname} approved.` };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Failed to approve device.';
    return { success: false, error: msg };
  }
}

/**
 * Reject pending device.
 */
export async function rejectDeviceAction(
  deviceId: string,
): Promise<DeviceActionResponse> {
  const session = await getSession();
  if (!session || !(await hasPermission(session.userId, 'devices.approve'))) return { success: false, error: 'Unauthorized.' };

  const device = await getDevice(deviceId);
  if (!device) return { success: false, error: 'Device not found.' };

  try {
    await rejectDevice(deviceId);
    invalidateAgentAuthCache(device.agentId ?? undefined);

    await auditAction({
      action: 'DEVICE_REJECTED',
      userId: session.userId,
      usernameSnapshot: session.username,
      resourceType: 'DEVICE',
      resourceId: deviceId,
      metadata: { hostname: device.hostname },
    });

    revalidatePath('/devices');
    revalidatePath(`/devices/${deviceId}`);
    return { success: true, message: `Device ${device.hostname} rejected.` };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Failed to reject device.';
    return { success: false, error: msg };
  }
}

/**
 * Trigger remote screen lock command.
 */
export async function remoteLockAction(deviceId: string): Promise<DeviceActionResponse> {
  return { success: false, error: 'Remote lock is not implemented.' };
}

/**
 * Trigger remote reboot command.
 */
export async function remoteRebootAction(deviceId: string): Promise<DeviceActionResponse> {
  return { success: false, error: 'Remote reboot is not implemented.' };
}

/**
 * Request immediate allowlisted inventory telemetry refresh from an enrolled approved Agent.
 */
export async function remoteSyncInventoryAction(deviceId: string): Promise<DeviceActionResponse> {
  return requestDiagnosticAction(deviceId, 'REFRESH_INVENTORY', '', 'Operator requested on-demand inventory refresh');
}

/**
 * Queue an allowlisted non-disruptive diagnostic request for an approved Agent endpoint.
 */
export async function requestDiagnosticAction(
  deviceId: string,
  diagnosticType: string,
  maintenanceWindow?: string,
  reason?: string,
): Promise<DeviceActionResponse> {
  const session = await getSession();
  if (!session || !(await hasPermission(session.userId, 'devices.manage'))) {
    return { success: false, error: 'Unauthorized.' };
  }
  if (!isAllowedDiagnosticType(diagnosticType)) {
    return { success: false, error: 'Requested diagnostic type is not in the security allowlist.' };
  }

  try {
    const req = await requestEndpointDiagnostic({
      deviceId,
      diagnosticType,
      requestedByUserId: session.userId,
      requestedByUsername: session.username,
      maintenanceWindow,
      reason,
    });
    revalidatePath(`/devices/${deviceId}`);
    return {
      success: true,
      message: `Queued ${req.diagnosticType} (${req.id.slice(0, 8)}) for the next authenticated Agent poll.`,
    };
  } catch (err: unknown) {
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Failed to queue diagnostic request.',
    };
  }
}

/**
 * Remove a discovered or stale device record from inventory.
 */
export async function deleteDeviceAction(deviceId: string): Promise<DeviceActionResponse> {
  const session = await getSession();
  if (!session || !(await hasPermission(session.userId, 'devices.manage'))) {
    return { success: false, error: 'Unauthorized.' };
  }

  const device = await getDevice(deviceId);
  if (!device) return { success: false, error: 'Device not found.' };

  try {
    await db.delete(schema.devices).where(eq(schema.devices.id, deviceId));
    invalidateAgentAuthCache(device.agentId ?? undefined);

    await auditAction({
      action: 'DEVICE_DELETED',
      userId: session.userId,
      usernameSnapshot: session.username,
      resourceType: 'DEVICE',
      resourceId: deviceId,
      metadata: {
        hostname: device.hostname,
        ipAddress: device.ipAddress,
        macAddress: device.macAddress,
      },
    });

    revalidatePath('/devices');
    revalidatePath('/devices/pending');
    revalidatePath('/dashboard');
    return { success: true, message: `Device ${device.hostname} removed.` };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Failed to delete device.';
    return { success: false, error: msg };
  }
}
