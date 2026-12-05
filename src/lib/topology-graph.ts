export interface TopologyInfraInput {
  id: string;
  hostname: string | null;
  managementIp: string;
  deviceType: string;
  manufacturer: string | null;
  model: string | null;
  status: string;
}

export interface TopologyLinkInput {
  id: string;
  sourceDeviceId: string;
  sourceInterface: string | null;
  destinationDeviceId: string | null;
  destinationHostname: string | null;
  destinationInterface: string | null;
  protocol: string;
  confidence: string;
  lastSeenAt?: number | null;
}

export interface TopologyEndpointInput {
  id: string;
  hostname: string;
  ipAddress: string | null;
  operatingSystem: string | null;
  osClassification: string | null;
  onlineStatus: string;
  switchId: string | null;
  vlanId: string | null;
  lastSeenAt?: number | null;
  agentInstalled?: boolean;
  managementStatus?: string | null;
}

export interface TopologyGraphFilters {
  search?: string;
  deviceType?: string;
  vlanId?: string;
  onlineStatus?: string;
  expandedSwitchId?: string | null;
  maxEndpointsPerSwitch?: number;
  viewMode?: 'PHYSICAL' | 'LOGICAL' | 'VLAN';
  staleThresholdMs?: number;
  now?: number;
}

export interface TopologyNode {
  id: string;
  kind: 'INFRA' | 'ENDPOINT' | 'CLUSTER';
  label: string;
  subLabel: string;
  deviceType: string;
  status: string;
  tier: 0 | 1 | 2;
  x: number;
  y: number;
  switchId?: string | null;
  vlanId?: string | null;
  endpointCount?: number;
}

export interface TopologyEdge {
  id: string;
  sourceId: string;
  targetId: string;
  sourceInterface: string | null;
  targetInterface: string | null;
  protocol: string;
  confidence: 'CONFIRMED' | 'INFERRED' | 'MANUAL';
  linkClass: 'CONFIRMED_PHYSICAL' | 'CONFIRMED_LOGICAL' | 'INFERRED' | 'STALE';
  stale?: boolean;
  lastSeenAt?: number | null;
}

export interface TopologyGraphResult {
  nodes: TopologyNode[];
  edges: TopologyEdge[];
  unattachedEndpoints: TopologyEndpointInput[];
  stats: {
    infraCount: number;
    linkedEndpointCount: number;
    unattachedCount: number;
    unmanagedOrUnknownCount: number;
    confirmedEdges: number;
    confirmedPhysicalEdges: number;
    confirmedLogicalEdges: number;
    inferredEdges: number;
    staleEdges: number;
    deduplicatedLinks: number;
    viewMode: 'PHYSICAL' | 'LOGICAL' | 'VLAN';
  };
}

function getTierForDeviceType(deviceType: string): 0 | 1 | 2 {
  const upper = deviceType.toUpperCase();
  if (upper === 'FIREWALL' || upper === 'ROUTER') return 0;
  if (upper === 'SWITCH' || upper === 'CONTROLLER') return 1;
  return 2;
}

function normalizeConfidence(val: string): 'CONFIRMED' | 'INFERRED' | 'MANUAL' {
  const upper = val.toUpperCase();
  if (upper === 'CONFIRMED') return 'CONFIRMED';
  if (upper === 'MANUAL') return 'MANUAL';
  return 'INFERRED';
}

/**
 * Generates a deterministic hierarchical topology graph from real inventory and link records.
 * Never fabricates physical connections for unattached endpoints.
 */
export function buildTopologyGraph(
  infraDevices: TopologyInfraInput[],
  links: TopologyLinkInput[],
  endpoints: TopologyEndpointInput[],
  filters: TopologyGraphFilters = {},
): TopologyGraphResult {
  const q = (filters.search ?? '').trim().toLowerCase();
  const typeFilter = (filters.deviceType ?? '').trim().toUpperCase();
  const vlanFilter = (filters.vlanId ?? '').trim();
  const statusFilter = (filters.onlineStatus ?? '').trim().toUpperCase();
  const maxPerSwitch = filters.maxEndpointsPerSwitch ?? 8;
  const viewMode = filters.viewMode ?? 'PHYSICAL';
  const staleThresholdMs = filters.staleThresholdMs ?? 30 * 60 * 1000;
  const now = filters.now ?? Date.now();

  const matchesQuery = (text: Array<string | null | undefined>) =>
    !q || text.some((v) => v?.toLowerCase().includes(q));

  const filteredInfra = infraDevices.filter((d) => {
    if (statusFilter && d.status.toUpperCase() !== statusFilter) return false;
    if (typeFilter && typeFilter !== 'ENDPOINT' && typeFilter !== 'SERVER' && typeFilter !== 'WORKSTATION') {
      if (d.deviceType.toUpperCase() !== typeFilter) return false;
    }
    if (!matchesQuery([d.hostname, d.managementIp, d.model, d.manufacturer, d.deviceType])) {
      return false;
    }
    return true;
  });

  const infraSet = new Set(filteredInfra.map((d) => d.id));

  const filteredEndpoints = endpoints.filter((ep) => {
    if (vlanFilter && ep.vlanId !== vlanFilter) return false;
    if (statusFilter && ep.onlineStatus.toUpperCase() !== statusFilter) return false;
    const isServer = (ep.osClassification ?? '').toLowerCase().includes('server') ||
      (ep.operatingSystem ?? '').toLowerCase().includes('server');
    if (typeFilter === 'SERVER' && !isServer) return false;
    if (typeFilter === 'WORKSTATION' && isServer) return false;
    if (typeFilter && ['ROUTER', 'SWITCH', 'FIREWALL', 'ACCESS_POINT'].includes(typeFilter)) {
      return false;
    }
    if (!matchesQuery([ep.hostname, ep.ipAddress, ep.operatingSystem])) return false;
    return true;
  });

  const unattachedEndpoints = filteredEndpoints.filter(
    (ep) => !ep.switchId || !infraSet.has(ep.switchId),
  );
  const attachedBySwitch = new Map<string, TopologyEndpointInput[]>();
  for (const ep of filteredEndpoints) {
    if (ep.switchId && infraSet.has(ep.switchId)) {
      const list = attachedBySwitch.get(ep.switchId) ?? [];
      list.push(ep);
      attachedBySwitch.set(ep.switchId, list);
    }
  }

  const tierNodes: Record<0 | 1 | 2, Omit<TopologyNode, 'x' | 'y'>[]> = {
    0: [],
    1: [],
    2: [],
  };

  for (const dev of filteredInfra) {
    const tier = getTierForDeviceType(dev.deviceType);
    tierNodes[tier].push({
      id: dev.id,
      kind: 'INFRA',
      label: dev.hostname || dev.managementIp,
      subLabel: dev.managementIp,
      deviceType: dev.deviceType,
      status: dev.status,
      tier,
    });
  }

  const edges: TopologyEdge[] = [];
  let confirmedEdges = 0;
  let confirmedPhysicalEdges = 0;
  let confirmedLogicalEdges = 0;
  let inferredEdges = 0;
  let staleEdges = 0;
  let deduplicatedLinks = 0;
  const seenEdgeKeys = new Set<string>();

  for (const link of links) {
    if (!infraSet.has(link.sourceDeviceId)) continue;
    if (!link.destinationDeviceId || !infraSet.has(link.destinationDeviceId)) continue;

    // Prevent bidirectional LLDP/CDP duplicate edges (e.g. A:Gi1->B:Gi2 and B:Gi2->A:Gi1)
    const aSide = `${link.sourceDeviceId}:${link.sourceInterface ?? ''}`;
    const bSide = `${link.destinationDeviceId}:${link.destinationInterface ?? ''}`;
    const canonicalPair = aSide < bSide ? `${aSide}<->${bSide}` : `${bSide}<->${aSide}`;
    if (seenEdgeKeys.has(canonicalPair)) {
      deduplicatedLinks++;
      continue;
    }
    seenEdgeKeys.add(canonicalPair);

    const confidence = normalizeConfidence(link.confidence);
    const stale = typeof link.lastSeenAt === 'number' ? now - link.lastSeenAt > staleThresholdMs : false;
    const isPhysicalProto = /^(LLDP|CDP|MAC_BRIDGE)$/i.test(link.protocol);
    const linkClass: TopologyEdge['linkClass'] = stale
      ? 'STALE'
      : confidence === 'CONFIRMED'
        ? isPhysicalProto
          ? 'CONFIRMED_PHYSICAL'
          : 'CONFIRMED_LOGICAL'
        : 'INFERRED';

    if (stale) staleEdges++;
    if (confidence === 'CONFIRMED') {
      confirmedEdges++;
      if (linkClass === 'CONFIRMED_PHYSICAL') confirmedPhysicalEdges++;
      else if (linkClass === 'CONFIRMED_LOGICAL') confirmedLogicalEdges++;
    } else {
      inferredEdges++;
    }

    edges.push({
      id: link.id,
      sourceId: link.sourceDeviceId,
      targetId: link.destinationDeviceId,
      sourceInterface: link.sourceInterface,
      targetInterface: link.destinationInterface,
      protocol: link.protocol,
      confidence,
      linkClass,
      stale,
      lastSeenAt: link.lastSeenAt ?? null,
    });
  }

  let linkedEndpointCount = 0;
  if (viewMode === 'VLAN') {
    const byVlan = new Map<string, TopologyEndpointInput[]>();
    for (const ep of filteredEndpoints) {
      const key = ep.vlanId || 'UNASSIGNED_VLAN';
      const arr = byVlan.get(key) ?? [];
      arr.push(ep);
      byVlan.set(key, arr);
    }
    const vlanClusterAnchor = tierNodes[1][0]?.id ?? tierNodes[0][0]?.id ?? null;
    for (const [vlanKey, eps] of byVlan.entries()) {
      const clusterId = `vlan-group:${vlanKey}`;
      linkedEndpointCount += eps.length;
      tierNodes[2].push({
        id: clusterId,
        kind: 'CLUSTER',
        label: vlanKey === 'UNASSIGNED_VLAN' ? 'Unassigned VLAN' : `VLAN Segment (${vlanKey.slice(0, 8)})`,
        subLabel: `${eps.length} endpoints`,
        deviceType: 'VLAN',
        status: eps.some((e) => e.onlineStatus === 'ONLINE') ? 'ONLINE' : 'OFFLINE',
        tier: 2,
        vlanId: vlanKey === 'UNASSIGNED_VLAN' ? null : vlanKey,
        endpointCount: eps.length,
      });
      if (vlanClusterAnchor) {
        confirmedLogicalEdges++;
        inferredEdges++;
        edges.push({
          id: `edge:vlan:${vlanKey}`,
          sourceId: vlanClusterAnchor,
          targetId: clusterId,
          sourceInterface: 'L2/L3 VLAN',
          targetInterface: null,
          protocol: 'VLAN_LOGICAL',
          confidence: 'INFERRED',
          linkClass: vlanKey === 'UNASSIGNED_VLAN' ? 'INFERRED' : 'CONFIRMED_LOGICAL',
        });
      }
    }
  } else {
    for (const [switchId, switchEndpoints] of attachedBySwitch.entries()) {
      const isExpanded = filters.expandedSwitchId === switchId;
      const limit = isExpanded ? 40 : maxPerSwitch;
      const visible = viewMode === 'LOGICAL' ? [] : switchEndpoints.slice(0, limit);
      const hiddenCount = viewMode === 'LOGICAL' ? switchEndpoints.length : Math.max(0, switchEndpoints.length - visible.length);

      for (const ep of visible) {
        linkedEndpointCount++;
        const isServer =
          (ep.osClassification ?? '').toLowerCase().includes('server') ||
          (ep.operatingSystem ?? '').toLowerCase().includes('server');
        const nodeId = `ep:${ep.id}`;
        tierNodes[2].push({
          id: nodeId,
          kind: 'ENDPOINT',
          label: ep.hostname,
          subLabel: ep.ipAddress || 'DHCP',
          deviceType: isServer ? 'SERVER' : 'WORKSTATION',
          status: ep.onlineStatus,
          tier: 2,
          switchId,
          vlanId: ep.vlanId,
        });
        inferredEdges++;
        edges.push({
          id: `edge:${switchId}:${ep.id}`,
          sourceId: switchId,
          targetId: nodeId,
          sourceInterface: 'Access Port',
          targetInterface: 'NIC',
          protocol: 'PORT_MAP',
          confidence: 'INFERRED',
          linkClass: 'INFERRED',
        });
      }

      if (hiddenCount > 0) {
        linkedEndpointCount += hiddenCount;
        const clusterId = `cluster:${switchId}`;
        tierNodes[2].push({
          id: clusterId,
          kind: 'CLUSTER',
          label: viewMode === 'LOGICAL' ? `${hiddenCount} Managed Hosts` : `+${hiddenCount} Endpoints`,
          subLabel: `${switchEndpoints.length} total attached`,
          deviceType: 'CLUSTER',
          status: 'ONLINE',
          tier: 2,
          switchId,
          endpointCount: hiddenCount,
        });
        inferredEdges++;
        edges.push({
          id: `edge:${switchId}:cluster`,
          sourceId: switchId,
          targetId: clusterId,
          sourceInterface: 'Multiple Ports',
          targetInterface: null,
          protocol: viewMode === 'LOGICAL' ? 'LOGICAL_GROUP' : 'CLUSTER',
          confidence: 'INFERRED',
          linkClass: 'INFERRED',
        });
      }
    }
  }

  // Assign deterministic coordinates per tier
  const CANVAS_WIDTH = 1100;
  const TIER_Y: Record<0 | 1 | 2, number> = { 0: 85, 1: 245, 2: 415 };
  const positionedNodes: TopologyNode[] = [];

  ([0, 1, 2] as const).forEach((tier) => {
    const items = tierNodes[tier];
    const count = items.length;
    if (count === 0) return;

    const minSpacing = 175;
    const effectiveWidth = Math.max(CANVAS_WIDTH, (count + 1) * minSpacing);
    const step = effectiveWidth / (count + 1);

    items.forEach((node, idx) => {
      positionedNodes.push({
        ...node,
        x: Math.round(step * (idx + 1)),
        y: TIER_Y[tier],
      });
    });
  });

  const unmanagedOrUnknownCount = filteredEndpoints.filter(
    (ep) => !ep.agentInstalled || ep.managementStatus === 'DISCOVERED' || ep.managementStatus === 'UNMANAGED',
  ).length;

  return {
    nodes: positionedNodes,
    edges,
    unattachedEndpoints,
    stats: {
      infraCount: filteredInfra.length,
      linkedEndpointCount,
      unattachedCount: unattachedEndpoints.length,
      unmanagedOrUnknownCount,
      confirmedEdges,
      confirmedPhysicalEdges,
      confirmedLogicalEdges,
      inferredEdges,
      staleEdges,
      deduplicatedLinks,
      viewMode,
    },
  };
}
