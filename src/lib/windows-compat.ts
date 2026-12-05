export interface WindowsCompatibilityRow {
  family: string;
  editions: string;
  agentSupport: 'FULL_DOTNET8' | 'LEGACY_UNSUPPORTED';
  domainJoinSupport: 'SUPPORTED' | 'UNSUPPORTED_HOME' | 'LOCAL_IT_ONLY';
  securitySupportStatus: 'SUPPORTED' | 'EXTENDED_OR_EOL';
  workflowNotes: string;
}

export const WINDOWS_COMPATIBILITY_MATRIX: WindowsCompatibilityRow[] = [
  {
    family: 'Windows 11',
    editions: 'Pro, Enterprise, Education',
    agentSupport: 'FULL_DOTNET8',
    domainJoinSupport: 'SUPPORTED',
    securitySupportStatus: 'SUPPORTED',
    workflowNotes: 'Full .NET 8 Agent telemetry, software rollouts, and verified domain readiness screening.',
  },
  {
    family: 'Windows 10',
    editions: 'Pro, Enterprise, Education (21H2/22H2/LTSC)',
    agentSupport: 'FULL_DOTNET8',
    domainJoinSupport: 'SUPPORTED',
    securitySupportStatus: 'SUPPORTED',
    workflowNotes: 'Full .NET 8 Agent telemetry, software rollouts, and verified domain readiness screening.',
  },
  {
    family: 'Windows 10 / 11 Home',
    editions: 'Home / Home Single Language',
    agentSupport: 'FULL_DOTNET8',
    domainJoinSupport: 'UNSUPPORTED_HOME',
    securitySupportStatus: 'SUPPORTED',
    workflowNotes: 'Active Directory Domain Join is unsupported by Microsoft on Home editions; upgrade to Pro/Enterprise required.',
  },
  {
    family: 'Windows 7',
    editions: 'Professional, Ultimate, Enterprise (SP1)',
    agentSupport: 'LEGACY_UNSUPPORTED',
    domainJoinSupport: 'LOCAL_IT_ONLY',
    securitySupportStatus: 'EXTENDED_OR_EOL',
    workflowNotes: 'End-of-life OS: .NET 8 Agent is incompatible. Track in legacy inventory; isolate/segment on dedicated VLAN and perform local IT domain verification only.',
  },
  {
    family: 'Windows Server',
    editions: '2016 / 2019 / 2022 Standard & Datacenter',
    agentSupport: 'FULL_DOTNET8',
    domainJoinSupport: 'LOCAL_IT_ONLY',
    securitySupportStatus: 'SUPPORTED',
    workflowNotes: 'Monitored as server-room infrastructure; domain promotion/demotion must follow dedicated server change control rather than workstation join flow.',
  },
];

export interface EndpointCompatibilityAssessment {
  tier: 'MODERN_ELIGIBLE' | 'HOME_EDITION_BLOCKED' | 'LEGACY_WINDOWS_7' | 'SERVER_INFRA' | 'UNKNOWN';
  agentCompatible: boolean;
  adJoinCapable: boolean;
  warnings: string[];
}

export function assessWindowsCompatibility(
  operatingSystem: string | null | undefined,
  edition: string | null | undefined,
): EndpointCompatibilityAssessment {
  const combined = `${operatingSystem ?? ''} ${edition ?? ''}`.trim();
  const lower = combined.toLowerCase();

  if (!combined || lower === 'unknown' || lower === 'windows') {
    return {
      tier: 'UNKNOWN',
      agentCompatible: false,
      adJoinCapable: false,
      warnings: ['Operating system edition is not yet confirmed via Agent or Active Directory.'],
    };
  }

  if (/\bwindows\s*7\b/i.test(combined)) {
    const legacyAdOk = /\b(pro|professional|ultimate|enterprise)\b/i.test(combined) && !/\bhome\b/i.test(combined);
    return {
      tier: 'LEGACY_WINDOWS_7',
      agentCompatible: false,
      adJoinCapable: legacyAdOk,
      warnings: [
        '.NET 8 Agent is not compatible with Windows 7.',
        'Obsolete OS (EOL): restrict lateral access and prioritize upgrade/replacement.',
      ],
    };
  }

  if (/\bserver\b/i.test(combined)) {
    return {
      tier: 'SERVER_INFRA',
      agentCompatible: true,
      adJoinCapable: false,
      warnings: ['Server operating systems require dedicated server change control, not workstation enrollment.'],
    };
  }

  if (/\bhome\b/i.test(combined)) {
    return {
      tier: 'HOME_EDITION_BLOCKED',
      agentCompatible: true,
      adJoinCapable: false,
      warnings: ['Windows Home edition does not support Active Directory domain join.'],
    };
  }

  if (/\bwindows\s*(10|11)\b/i.test(combined) && /\b(pro|professional|enterprise|education)\b/i.test(combined)) {
    return {
      tier: 'MODERN_ELIGIBLE',
      agentCompatible: true,
      adJoinCapable: true,
      warnings: [],
    };
  }

  return {
    tier: 'UNKNOWN',
    agentCompatible: /\bwindows\s*(10|11)\b/i.test(combined),
    adJoinCapable: false,
    warnings: ['Confirm Windows edition (Pro/Enterprise) before domain enrollment.'],
  };
}
