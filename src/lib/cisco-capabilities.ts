export interface CiscoCapabilityProfile {
  family: string;
  os: string;
  protocols: {
    snmpv3: boolean;
    snmpv2c: boolean;
    restconf: boolean;
    netconf: boolean;
    httpsWebUi: boolean;
  };
  supportedTelemetry: string[];
  notes: string;
}

export const CISCO_CAPABILITY_PROFILES: CiscoCapabilityProfile[] = [
  {
    family: 'Catalyst 9200 / 9300 / 9500',
    os: 'Cisco IOS-XE 16.x / 17.x',
    protocols: { snmpv3: true, snmpv2c: true, restconf: true, netconf: true, httpsWebUi: true },
    supportedTelemetry: ['Interfaces (YANG/SNMP)', 'PoE Draw', 'LLDP/CDP', 'CPU/Memory/Temp', 'Config Export'],
    notes: 'Full RESTCONF read-only interface support when SWITCH_RESTCONF_ENABLED=true and valid TLS CA is configured.',
  },
  {
    family: 'Catalyst 2960-X / 3560 / 3750',
    os: 'Cisco IOS Classic 15.x',
    protocols: { snmpv3: true, snmpv2c: true, restconf: false, netconf: false, httpsWebUi: true },
    supportedTelemetry: ['SNMP MIB-II Interfaces', 'CDP/LLDP Neighbors', 'MAC Bridge Table', 'Config Export'],
    notes: 'RESTCONF is unsupported on IOS 15.x; use encrypted config vault + HTTPS Web Management + SNMP.',
  },
  {
    family: 'Cisco Business CBS250 / CBS350 / SG350',
    os: 'Cisco Small Business Firmware',
    protocols: { snmpv3: true, snmpv2c: true, restconf: false, netconf: false, httpsWebUi: true },
    supportedTelemetry: ['SNMP Interfaces', 'LLDP Neighbors', 'VLAN Table', 'Config Export'],
    notes: 'Configuration syntax differs from IOS-XE; review parsed configuration warnings before baseline diffing.',
  },
];

export function detectCiscoCapabilities(
  manufacturer: string | null | undefined,
  model: string | null | undefined,
  osName: string | null | undefined,
): CiscoCapabilityProfile {
  const combined = `${manufacturer ?? ''} ${model ?? ''} ${osName ?? ''}`.toLowerCase();
  if (/9[235]00|ios-xe|iosxe|cat9k/i.test(combined)) {
    return CISCO_CAPABILITY_PROFILES[0]!;
  }
  if (/cbs|sg[235]50|small business/i.test(combined)) {
    return CISCO_CAPABILITY_PROFILES[2]!;
  }
  return CISCO_CAPABILITY_PROFILES[1]!;
}
