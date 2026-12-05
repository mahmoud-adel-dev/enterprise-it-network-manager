export function normalizeDomainStatus(value: unknown): 'DOMAIN_JOINED' | 'WORKGROUP' | 'UNKNOWN' {
  if (value === 'JOINED' || value === 'DOMAIN_JOINED') return 'DOMAIN_JOINED';
  if (value === 'WORKGROUP') return 'WORKGROUP';
  return 'UNKNOWN';
}
export function domainReadiness(device: {
  agentInstalled: boolean; approvalStatus: string; managementStatus: string;
  onlineStatus: string; lastSeenAt: Date | null; lastInventoryAt: Date | null; domainStatus: string;
  operatingSystem: string | null; operatingSystemEdition: string | null;
}, now = Date.now()): string[] {
  const problems: string[] = [];
  if (!device.agentInstalled || device.approvalStatus !== 'APPROVED' || device.managementStatus !== 'MANAGED') problems.push('Agent not enrolled and approved.');
  if (device.onlineStatus !== 'ONLINE' || !device.lastSeenAt || now - device.lastSeenAt.getTime() > 180000 || device.lastSeenAt.getTime() > now) problems.push('No recent heartbeat (3 minutes).');
  if (!device.lastInventoryAt || (now - device.lastInventoryAt.getTime() > 7 * 3600000 || device.lastInventoryAt.getTime() > now)) problems.push('Recent hardware inventory required.');
  if (device.domainStatus !== 'WORKGROUP') problems.push('Device is not confirmed as workgroup.');
  const os = `${device.operatingSystem ?? ''} ${device.operatingSystemEdition ?? ''}`;
  if (!/windows\s+(10|11)\b/i.test(os)) problems.push('Modern Windows 10/11 required for the .NET 8 Agent workflow; legacy Windows needs local IT review.');
  if (!/windows/i.test(os) || !/\b(pro|professional|enterprise|education)\b/i.test(os) || /\b(home|server)\b/i.test(os)) problems.push('Supported workstation Windows edition is not confirmed.');
  return problems;
}
