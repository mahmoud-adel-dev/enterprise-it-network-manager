'use client';

import { useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useLanguage } from '@/lib/i18n/language-context';
import {
  buildTopologyGraph,
  type TopologyEdge,
  type TopologyEndpointInput,
  type TopologyInfraInput,
  type TopologyLinkInput,
  type TopologyNode,
} from '@/lib/topology-graph';
import {
  GitBranch,
  Info,
  Maximize2,
  Monitor,
  Network,
  Router as RouterIcon,
  Search,
  Server,
  Shield,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

interface TopologyLinkFull extends TopologyLinkInput {
  sourceDevice: { id: string; hostname: string | null; ip: string };
  destinationDevice: { id: string; hostname: string | null; ip: string } | null;
}

interface VlanFilterOption {
  id: string;
  vlanNumber: number;
  name: string;
}

interface TopologyViewProps {
  devices: TopologyInfraInput[];
  links: TopologyLinkFull[];
  endpoints: TopologyEndpointInput[];
  vlans: VlanFilterOption[];
}

export function TopologyView({ devices, links, endpoints, vlans }: TopologyViewProps) {
  const { lang } = useLanguage();
  const isAr = lang === 'ar';

  const [search, setSearch] = useState('');
  const [deviceType, setDeviceType] = useState('');
  const [vlanId, setVlanId] = useState('');
  const [onlineStatus, setOnlineStatus] = useState('');
  const [viewMode, setViewMode] = useState<'PHYSICAL' | 'LOGICAL' | 'VLAN'>('PHYSICAL');
  const [expandedSwitchId, setExpandedSwitchId] = useState<string | null>(null);

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(devices[0]?.id ?? null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ dragging: boolean; startX: number; startY: number; origX: number; origY: number }>({
    dragging: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
  });

  const graph = useMemo(
    () =>
      buildTopologyGraph(devices, links, endpoints, {
        search,
        deviceType,
        vlanId,
        onlineStatus,
        viewMode,
        expandedSwitchId,
        maxEndpointsPerSwitch: 8,
      }),
    [devices, links, endpoints, search, deviceType, vlanId, onlineStatus, viewMode, expandedSwitchId]
  );

  const nodeMap = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph.nodes]);

  const selectedNode: TopologyNode | null =
    (selectedNodeId ? nodeMap.get(selectedNodeId) : null) ?? graph.nodes[0] ?? null;

  const selectedEdge: TopologyEdge | null =
    selectedEdgeId ? graph.edges.find((e) => e.id === selectedEdgeId) ?? null : null;

  const selectedInfraDevice =
    selectedNode?.kind === 'INFRA' ? devices.find((d) => d.id === selectedNode.id) ?? null : null;

  const selectedDeviceLinks = useMemo(() => {
    if (!selectedInfraDevice) return [];
    return links.filter(
      (l) => l.sourceDeviceId === selectedInfraDevice.id || l.destinationDeviceId === selectedInfraDevice.id
    );
  }, [links, selectedInfraDevice]);

  const attachedEndpoints = useMemo(() => {
    if (!selectedInfraDevice) return [];
    return endpoints.filter((e) => e.switchId === selectedInfraDevice.id);
  }, [endpoints, selectedInfraDevice]);

  const resetViewport = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  if (devices.length === 0 && endpoints.length === 0) {
    return (
      <div className="border rounded-xl p-16 text-center text-muted-foreground bg-muted/10">
        <GitBranch className="size-12 mx-auto mb-3 opacity-30" />
        <p className="font-medium text-lg text-foreground">
          {isAr ? 'لا توجد بيانات طوبولوجيا بعد' : 'No topology data available'}
        </p>
        <p className="text-sm mt-1">
          {isAr
            ? 'سجّل السويتشات والراوترات أو نفّذ فحص الشبكة لبناء الرسم الطوبولوجي.'
            : 'Register infrastructure switches and routers or run network discovery to render the topology graph.'}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Grounding Notice */}
      <div className="border border-border/80 rounded-xl p-4 bg-muted/20 flex items-start gap-3">
        <Info className="size-5 text-blue-500 shrink-0 mt-0.5" />
        <div className="text-xs space-y-1">
          <p className="font-semibold text-foreground">
            {isAr ? 'التمثيل الواقعي للطوبولوجيا ومنع الروابط الوهمية' : 'Topology Grounding & Link Verification'}
          </p>
          <p className="text-muted-foreground leading-relaxed">
            {isAr
              ? 'الخطوط المتصلة تمثل روابط مؤكدة (LLDP/CDP/Manual)، والخطوط المتقطعة تمثل ارتباطات مستنتجة (Inferred)، بينما الأجهزة غير المربوطة بمنفذ سويتش تبقى معزولة في قائمة Edge Pool دون اختلاق وصلات غير حقيقية.'
              : 'Solid edges indicate confirmed LLDP/CDP/Manual links, dashed edges indicate inferred port mappings, and unassociated endpoints remain in the Edge Pool without fabricated links.'}
          </p>
        </div>
      </div>

      {/* Filters & Stats Bar */}
      <div className="rounded-xl border border-border bg-card p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[280px]">
          <div className="relative flex-1 min-w-[180px] max-w-xs">
            <Search className="absolute start-2.5 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={isAr ? 'بحث بالاسم أو IP...' : 'Search hostname or IP...'}
              className="ps-8 pe-3 h-8 w-full rounded-lg border border-input bg-background text-xs focus:outline-none focus:ring-2 focus:ring-ring/50"
            />
          </div>

          <select
            value={deviceType}
            onChange={(e) => setDeviceType(e.target.value)}
            className="h-8 px-2.5 rounded-lg border border-input bg-background text-xs"
          >
            <option value="">{isAr ? 'كل الأنواع' : 'All Types'}</option>
            <option value="FIREWALL">Firewall</option>
            <option value="ROUTER">Router</option>
            <option value="SWITCH">Switch</option>
            <option value="SERVER">Server</option>
            <option value="WORKSTATION">Workstation</option>
          </select>

          <select
            value={vlanId}
            onChange={(e) => setVlanId(e.target.value)}
            className="h-8 px-2.5 rounded-lg border border-input bg-background text-xs"
          >
            <option value="">{isAr ? 'كل شبكات VLAN' : 'All VLANs'}</option>
            {vlans.map((v) => (
              <option key={v.id} value={v.id}>
                VLAN {v.vlanNumber} — {v.name}
              </option>
            ))}
          </select>

          <select
            value={onlineStatus}
            onChange={(e) => setOnlineStatus(e.target.value)}
            className="h-8 px-2.5 rounded-lg border border-input bg-background text-xs"
          >
            <option value="">{isAr ? 'كل الحالات' : 'All Status'}</option>
            <option value="ONLINE">ONLINE</option>
            <option value="OFFLINE">OFFLINE</option>
            <option value="UNKNOWN">UNKNOWN</option>
          </select>

          <div className="inline-flex rounded-lg border border-input bg-background p-0.5 text-xs">
            {(['PHYSICAL', 'LOGICAL', 'VLAN'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setViewMode(m)}
                className={`px-2.5 py-1 rounded-md transition-colors ${
                  viewMode === m ? 'bg-primary text-primary-foreground font-medium' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {m}
              </button>
            ))}
          </div>
        </div>

        {/* Zoom Controls */}
        <div className="flex items-center gap-1.5">
          <Badge variant="outline" className="font-mono text-[11px]">
            {graph.stats.infraCount} Infra • {graph.stats.linkedEndpointCount} Linked • {graph.stats.unattachedCount} Edge
          </Badge>
          <Button type="button" variant="outline" size="sm" className="h-8 w-8 p-0" onClick={() => setZoom((z) => Math.min(2.2, Number((z + 0.2).toFixed(1))))} title="Zoom In">
            <ZoomIn className="size-3.5" />
          </Button>
          <Button type="button" variant="outline" size="sm" className="h-8 w-8 p-0" onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.2).toFixed(1))))} title="Zoom Out">
            <ZoomOut className="size-3.5" />
          </Button>
          <Button type="button" variant="outline" size="sm" className="h-8 px-2 text-xs gap-1" onClick={resetViewport} title="Reset View">
            <Maximize2 className="size-3.5" />
            <span>{Math.round(zoom * 100)}%</span>
          </Button>
        </div>
      </div>

      {/* Interactive SVG Hierarchical Graph Canvas */}
      <div className="rounded-2xl border border-border bg-card overflow-hidden shadow-sm">
        <div className="border-b border-border/60 bg-muted/30 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-4 text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <span className="inline-block w-5 h-0.5 bg-emerald-500" />
              <span>{isAr ? 'رابط فيزيائي مؤكد (LLDP/CDP)' : 'Confirmed Physical'} ({graph.stats.confirmedPhysicalEdges})</span>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block w-5 h-0.5 bg-indigo-500" />
              <span>{isAr ? 'رابط منطقي مؤكد' : 'Confirmed Logical'} ({graph.stats.confirmedLogicalEdges})</span>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block w-5 h-0.5 border-t-2 border-dashed border-sky-500" />
              <span>{isAr ? 'ارتباط مستنتج' : 'Inferred Link'} ({graph.stats.inferredEdges})</span>
            </span>
            {graph.stats.unmanagedOrUnknownCount > 0 && (
              <Badge variant="outline" className="text-[10px]">
                {graph.stats.unmanagedOrUnknownCount} Unmanaged / Unknown Endpoints
              </Badge>
            )}
            {graph.stats.staleEdges > 0 && (
              <Badge variant="warning" className="text-[10px]">
                {graph.stats.staleEdges} Stale Links (&gt;30m)
              </Badge>
            )}
            {graph.stats.deduplicatedLinks > 0 && (
              <span className="text-[10px]">({graph.stats.deduplicatedLinks} duplicate bidirectional links collapsed)</span>
            )}
          </div>
          <span className="text-[11px] text-muted-foreground">
            {isAr ? 'اسحب اللوحة للتحريك واضغط على أي عقدة أو خط لمعاينة التفاصيل' : 'Drag canvas to pan • Click any node or edge to inspect'}
          </span>
        </div>

        <div
          className="relative h-[480px] w-full bg-background/60 overflow-hidden cursor-grab active:cursor-grabbing select-none"
          dir="ltr"
          onWheel={(e) => {
            e.preventDefault();
            const delta = e.deltaY < 0 ? 0.1 : -0.1;
            setZoom((z) => Math.max(0.45, Math.min(2.4, Number((z + delta).toFixed(2)))));
          }}
          onMouseDown={(e) => {
            dragRef.current = {
              dragging: true,
              startX: e.clientX,
              startY: e.clientY,
              origX: pan.x,
              origY: pan.y,
            };
          }}
          onMouseMove={(e) => {
            if (!dragRef.current.dragging) return;
            setPan({
              x: dragRef.current.origX + (e.clientX - dragRef.current.startX),
              y: dragRef.current.origY + (e.clientY - dragRef.current.startY),
            });
          }}
          onMouseUp={() => {
            dragRef.current.dragging = false;
          }}
          onMouseLeave={() => {
            dragRef.current.dragging = false;
          }}
        >
          {/* Tier Background Labels */}
          <div className="pointer-events-none absolute start-3 top-3 space-y-24 text-[10px] font-mono text-muted-foreground/60">
            <div>TIER 0 • CORE / ROUTERS / FIREWALLS</div>
            <div>TIER 1 • DISTRIBUTION / ACCESS SWITCHES</div>
            <div>TIER 2 • SERVERS &amp; ATTACHED ENDPOINTS</div>
          </div>

          {graph.nodes.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-xs text-muted-foreground p-6 text-center">
              <Network className="size-10 mb-2 opacity-30" />
              <p className="font-medium text-foreground">
                {isAr
                  ? 'لا توجد أجهزة بنية تحتية مسجلة تطابق الفلتر الحالي'
                  : 'No registered infrastructure nodes match current filters'}
              </p>
              <p className="mt-1">
                {isAr
                  ? `الأجهزة غير المربوطة بالسويتشات معروضة أدناه في قسم Edge Pool (${graph.unattachedEndpoints.length} جهاز).`
                  : `Unassociated endpoints are listed in the Edge Pool below (${graph.unattachedEndpoints.length}).`}
              </p>
            </div>
          ) : (
            <svg className="w-full h-full" viewBox="0 0 1100 500">
              <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
                {/* Edges */}
                {graph.edges.map((edge) => {
                  const src = nodeMap.get(edge.sourceId);
                  const dst = nodeMap.get(edge.targetId);
                  if (!src || !dst) return null;
                  const isEdgeSelected = selectedEdgeId === edge.id;
                  const strokeColor =
                    edge.linkClass === 'STALE'
                      ? '#f59e0b'
                      : edge.linkClass === 'CONFIRMED_PHYSICAL'
                        ? '#10b981'
                        : edge.linkClass === 'CONFIRMED_LOGICAL'
                          ? '#6366f1'
                          : '#0ea5e9';
                  return (
                    <g
                      key={edge.id}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedEdgeId(edge.id);
                      }}
                      className="cursor-pointer"
                    >
                      <line
                        x1={src.x}
                        y1={src.y + 24}
                        x2={dst.x}
                        y2={dst.y - 24}
                        stroke={strokeColor}
                        strokeWidth={isEdgeSelected ? 3.5 : edge.confidence === 'CONFIRMED' ? 2.2 : 1.5}
                        strokeDasharray={edge.linkClass === 'INFERRED' || edge.linkClass === 'STALE' ? '6 4' : undefined}
                        opacity={isEdgeSelected ? 1 : 0.75}
                      />
                    </g>
                  );
                })}

                {/* Nodes */}
                {graph.nodes.map((node) => {
                  const isSelected = selectedNode?.id === node.id;
                  const isOnline = node.status.toUpperCase() === 'ONLINE';
                  const isOffline = node.status.toUpperCase() === 'OFFLINE';
                  const statusColor = isOnline ? '#10b981' : isOffline ? '#ef4444' : '#94a3b8';

                  const boxWidth = node.kind === 'CLUSTER' ? 132 : 148;
                  const boxHeight = 52;

                  return (
                    <g
                      key={node.id}
                      transform={`translate(${node.x - boxWidth / 2}, ${node.y - boxHeight / 2})`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedEdgeId(null);
                        setSelectedNodeId(node.id);
                        if (node.kind === 'CLUSTER' && node.switchId) {
                          setExpandedSwitchId((prev) => (prev === node.switchId ? null : node.switchId ?? null));
                        }
                      }}
                      className="cursor-pointer"
                    >
                      <rect
                        width={boxWidth}
                        height={boxHeight}
                        rx={10}
                        fill="var(--card)"
                        stroke={isSelected ? '#4f46e5' : 'var(--border)'}
                        strokeWidth={isSelected ? 2.5 : 1.2}
                      />
                      <circle cx={14} cy={17} r={4.5} fill={statusColor} />
                      <text
                        x={25}
                        y={20}
                        fill="var(--foreground)"
                        fontSize="11"
                        fontWeight="700"
                        fontFamily="ui-sans-serif, system-ui, sans-serif"
                      >
                        {node.label.length > 16 ? `${node.label.slice(0, 15)}…` : node.label}
                      </text>
                      <text
                        x={14}
                        y={38}
                        fill="var(--muted-foreground)"
                        fontSize="9.5"
                        fontFamily="ui-monospace, monospace"
                      >
                        {node.subLabel.length > 20 ? `${node.subLabel.slice(0, 19)}…` : node.subLabel}
                      </text>
                    </g>
                  );
                })}
              </g>
            </svg>
          )}
        </div>
      </div>

      {/* Inspector Card for Selected Node / Edge */}
      {(selectedInfraDevice || selectedEdge || selectedNode?.kind === 'ENDPOINT') && (
        <div className="rounded-xl border border-border bg-card p-5 grid grid-cols-1 md:grid-cols-2 gap-6">
          {selectedInfraDevice ? (
            <>
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="font-semibold text-sm flex items-center gap-2">
                    {selectedInfraDevice.deviceType === 'ROUTER' ? (
                      <RouterIcon className="size-4 text-indigo-500" />
                    ) : selectedInfraDevice.deviceType === 'FIREWALL' ? (
                      <Shield className="size-4 text-amber-500" />
                    ) : (
                      <Server className="size-4 text-primary" />
                    )}
                    <span>{selectedInfraDevice.hostname || selectedInfraDevice.managementIp}</span>
                  </h4>
                  <Badge variant="outline" className="text-[10px]">{selectedInfraDevice.deviceType}</Badge>
                </div>

                <div className="bg-muted/20 border rounded-lg p-3 text-xs space-y-1.5 font-mono">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Management IP:</span>
                    <span>{selectedInfraDevice.managementIp}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Vendor / Model:</span>
                    <span>{selectedInfraDevice.manufacturer || ''} {selectedInfraDevice.model || '—'}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Inter-Switch Links:</span>
                    <span>{selectedDeviceLinks.length}</span>
                  </div>
                </div>

                {selectedInfraDevice.deviceType === 'SWITCH' && (
                  <Link href={`/network/switches/${selectedInfraDevice.id}`} className="inline-block text-xs text-primary hover:underline">
                    {isAr ? 'فتح إدارة السويتش وخزنة الإعدادات ←' : 'Open Switch Management & Config Vault →'}
                  </Link>
                )}
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h5 className="text-xs font-semibold text-muted-foreground uppercase">
                    {isAr ? `الأجهزة المتصلة (${attachedEndpoints.length})` : `Correlated Endpoints (${attachedEndpoints.length})`}
                  </h5>
                  {attachedEndpoints.length > 8 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-6 text-[11px]"
                      onClick={() =>
                        setExpandedSwitchId((prev) =>
                          prev === selectedInfraDevice.id ? null : selectedInfraDevice.id
                        )
                      }
                    >
                      {expandedSwitchId === selectedInfraDevice.id
                        ? isAr ? 'طيّ القائمة' : 'Collapse in Graph'
                        : isAr ? 'توسيع في الرسم' : 'Expand in Graph'}
                    </Button>
                  )}
                </div>
                <div className="border rounded-lg max-h-48 overflow-y-auto divide-y text-xs">
                  {attachedEndpoints.length === 0 ? (
                    <div className="p-4 text-center text-muted-foreground">
                      {isAr ? 'لا توجد أجهزة مرتبطة بهذا السويتش بعد.' : 'No correlated endpoints attached to this device yet.'}
                    </div>
                  ) : (
                    attachedEndpoints.map((ep) => (
                      <Link key={ep.id} href={`/devices/${ep.id}`} className="p-2.5 flex items-center justify-between hover:bg-muted/20">
                        <div>
                          <div className="font-medium">{ep.hostname}</div>
                          <div className="font-mono text-[11px] text-muted-foreground">{ep.ipAddress || 'DHCP'}</div>
                        </div>
                        <Badge variant={ep.onlineStatus === 'ONLINE' ? 'success' : 'secondary'} className="text-[9px]">
                          {ep.onlineStatus}
                        </Badge>
                      </Link>
                    ))
                  )}
                </div>
              </div>
            </>
          ) : selectedEdge ? (
            <div className="md:col-span-2 flex flex-wrap items-center justify-between gap-4 text-xs">
              <div className="space-y-1">
                <div className="font-semibold text-sm">
                  {nodeMap.get(selectedEdge.sourceId)?.label} ({selectedEdge.sourceInterface || 'Port'}) →{' '}
                  {nodeMap.get(selectedEdge.targetId)?.label} ({selectedEdge.targetInterface || 'Port'})
                </div>
                <div className="text-muted-foreground font-mono">
                  Protocol: {selectedEdge.protocol} • Confidence: {selectedEdge.confidence}
                </div>
              </div>
              <Badge variant={selectedEdge.confidence === 'CONFIRMED' ? 'success' : 'secondary'}>
                {selectedEdge.confidence}
              </Badge>
            </div>
          ) : selectedNode?.kind === 'ENDPOINT' ? (
            <div className="md:col-span-2 flex items-center justify-between text-xs">
              <div>
                <div className="font-semibold text-sm">{selectedNode.label}</div>
                <div className="font-mono text-muted-foreground">{selectedNode.subLabel}</div>
              </div>
              <Link href={`/devices/${selectedNode.id.replace('ep:', '')}`}>
                <Button size="sm" variant="outline" className="text-xs">
                  {isAr ? 'عرض تفاصيل الجهاز' : 'Open Endpoint Details'}
                </Button>
              </Link>
            </div>
          ) : null}
        </div>
      )}

      {/* Unattached / Edge Endpoints Pool */}
      <div className="border border-border rounded-xl p-5 bg-card space-y-3">
        <div className="flex flex-wrap justify-between items-center gap-2">
          <h3 className="font-semibold text-base flex items-center gap-2">
            <Monitor className="size-4 text-primary" />
            <span>
              {isAr
                ? `الأجهزة غير المربوطة بمنافذ سويتش (${graph.unattachedEndpoints.length})`
                : `Unattached / Edge Endpoints Pool (${graph.unattachedEndpoints.length})`}
            </span>
          </h3>
          <span className="text-xs text-muted-foreground">
            {isAr
              ? 'أجهزة مرصودة عبر الفحص أو الـ Agent دون ربط فيزيائي بمنفذ سويتش بعد'
              : 'Discovered or enrolled endpoints awaiting verified switch-port correlation'}
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2 max-h-64 overflow-y-auto">
          {graph.unattachedEndpoints.slice(0, 60).map((ep) => (
            <Link
              key={ep.id}
              href={`/devices/${ep.id}`}
              className="border border-border/80 rounded-lg p-2.5 bg-muted/10 hover:bg-muted/30 text-xs space-y-1 transition-colors"
            >
              <div className="font-medium truncate text-foreground" title={ep.hostname}>
                {ep.hostname}
              </div>
              <div className="font-mono text-[10px] text-muted-foreground truncate">
                {ep.ipAddress || 'No IP'}
              </div>
              <Badge variant={ep.onlineStatus === 'ONLINE' ? 'success' : 'secondary'} className="text-[8px] h-4 px-1">
                {ep.onlineStatus}
              </Badge>
            </Link>
          ))}
        </div>
      </div>
    </div>
  );
}
