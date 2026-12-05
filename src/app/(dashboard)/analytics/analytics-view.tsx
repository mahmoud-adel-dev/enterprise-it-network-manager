'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Activity,
  CheckCircle2,
  ExternalLink,
  Layers,
  Network,
  Radio,
  Server,
  ShieldAlert,
  ShieldCheck,
  TrendingUp,
} from 'lucide-react';
import { useLanguage } from '@/lib/i18n/language-context';
import { timeAgo } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { AnalyticsData, IpSlot } from '@/server/services/analytics';

export function AnalyticsView({ data }: { data: AnalyticsData }) {
  const router = useRouter();
  const { lang } = useLanguage();
  const isAr = lang === 'ar';

  const [hoveredScanIdx, setHoveredScanIdx] = useState<number | null>(null);
  const [selectedVlanKey, setSelectedVlanKey] = useState<string>(
    data.vlanMatrices[0]?.key ?? ''
  );
  const [slotFilter, setSlotFilter] = useState<'ALL' | 'USED' | 'FREE'>('ALL');
  const [hoveredSlot, setHoveredSlot] = useState<IpSlot | null>(null);

  const selectedVlan = useMemo(
    () =>
      data.vlanMatrices.find((v) => v.key === selectedVlanKey) ??
      data.vlanMatrices[0] ??
      null,
    [data.vlanMatrices, selectedVlanKey]
  );

  const visibleSlots = useMemo(() => {
    if (!selectedVlan) return [];
    if (slotFilter === 'USED') return selectedVlan.slots.filter((s) => s.status !== 'UNVERIFIED_UNRESPONSIVE');
    if (slotFilter === 'FREE') return selectedVlan.slots.filter((s) => s.status === 'UNVERIFIED_UNRESPONSIVE');
    return selectedVlan.slots;
  }, [selectedVlan, slotFilter]);

  // SVG Chart geometry for scan history
  const chartWidth = 600;
  const chartHeight = 180;
  const history = data.scanHistory;
  const maxScanHosts = Math.max(
    10,
    ...history.map((s) => Math.max(s.hostsChecked, s.hostsResponded))
  );

  const getScanX = (idx: number) =>
    history.length <= 1 ? chartWidth / 2 : (idx / (history.length - 1)) * chartWidth;
  const getScanY = (val: number) => chartHeight - (val / maxScanHosts) * (chartHeight - 16) - 8;

  const respondedPath =
    history.length > 0
      ? history
          .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${getScanX(i)} ${getScanY(pt.hostsResponded)}`)
          .join(' ')
      : '';
  const respondedArea =
    history.length > 1
      ? `${respondedPath} L ${getScanX(history.length - 1)} ${chartHeight} L ${getScanX(0)} ${chartHeight} Z`
      : '';

  // OS Donut calculation (r=60 => circumference ~ 377)
  const circumference = 2 * Math.PI * 60;
  const osSegments = useMemo(() => {
    const total = data.osDistribution.totalNodes;
    if (total === 0) return [];
    let offset = 0;
    return data.osDistribution.slices.map((slice) => {
      const length = (slice.count / total) * circumference;
      const seg = { ...slice, length, offset };
      offset -= length;
      return seg;
    });
  }, [data.osDistribution, circumference]);

  // AD Posture Gauge (r=45 => circumference ~ 283)
  const gaugeCirc = 2 * Math.PI * 45;
  const gaugeDashOffset =
    gaugeCirc - (data.domainPosture.scorePct / 100) * gaugeCirc;

  return (
    <div className="w-full space-y-6 px-4 sm:px-6 lg:px-8 py-6">
      {/* 1. Header & Latest Scan Selector */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border/60 pb-5">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary border border-primary/20">
              <Activity className="size-4" />
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-foreground">
              {isAr ? 'التحليلات وتوزيع عناوين الشبكة' : 'Analytics & IP Allocation'}
            </h1>
          </div>
          <p className="text-muted-foreground text-xs sm:text-sm mt-1">
            {isAr
              ? 'إحصاءات حية مبنية دائماً على آخر فحص للشبكة، مع مصفوفة توزيع العناوين (IP) لكل VLAN.'
              : 'Live telemetry driven by the latest network discovery scan and per-VLAN IP allocation.'}
          </p>
        </div>

        {/* Scan Selector (Always defaults to Latest Scan) */}
        <div className="flex flex-wrap items-center gap-2.5">
          {data.recentScans.length > 0 && (
            <select
              aria-label={isAr ? 'اختر الفحص' : 'Select discovery scan'}
              value={data.activeScan?.id ?? ''}
              onChange={(e) => {
                const val = e.target.value;
                router.push(val ? `/analytics?scan=${val}` : '/analytics');
              }}
              className="h-9 px-3 rounded-xl border border-border bg-card text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-ring/50"
            >
              {data.recentScans.map((scan, idx) => (
                <option key={scan.id} value={scan.id}>
                  {idx === 0
                    ? isAr
                      ? `آخر فحص: ${scan.scopeName} (${scan.cidr})`
                      : `Latest: ${scan.scopeName} (${scan.cidr})`
                    : `${scan.scopeName} (${scan.cidr}) • ${scan.hostsResponded} ${isAr ? 'جهاز' : 'hosts'}`}
                </option>
              ))}
            </select>
          )}

          <Link href="/network/discovery">
            <Button size="sm" variant="outline" className="gap-1.5 h-9">
              <Radio className="size-3.5 text-primary" />
              <span>{isAr ? 'إجراء فحص جديد' : 'Run New Scan'}</span>
            </Button>
          </Link>
        </div>
      </div>

      {/* Active / Latest Scan Banner */}
      {data.activeScan ? (
        <div className="rounded-xl border border-primary/25 bg-primary/5 p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-primary/15 text-primary">
              <Radio className="size-4" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-bold text-foreground">
                  {data.activeScan.scopeName}
                </span>
                <Badge variant="outline" className="font-mono text-xs">
                  {data.activeScan.cidr}
                </Badge>
                <Badge
                  variant={
                    data.activeScan.status === 'COMPLETED'
                      ? 'success'
                      : data.activeScan.status === 'FAILED'
                        ? 'destructive'
                        : 'secondary'
                  }
                  className="text-[10px]"
                >
                  {data.activeScan.status}
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground mt-0.5">
                {isAr
                  ? `تم فحص ${data.activeScan.hostsChecked} عنوان واستجاب ${data.activeScan.hostsResponded} جهاز • ${timeAgo(new Date(data.activeScan.createdAt))}`
                  : `Checked ${data.activeScan.hostsChecked} IPs • ${data.activeScan.hostsResponded} responded • ${timeAgo(new Date(data.activeScan.createdAt))}`}
              </p>
            </div>
          </div>

          <Link href={`/devices?scan=${data.activeScan.id}`}>
            <Button size="sm" variant="secondary" className="gap-1.5 text-xs">
              <span>{isAr ? 'عرض أجهزة هذا الفحص' : 'View Scan Devices'}</span>
              <ExternalLink className="size-3.5" />
            </Button>
          </Link>
        </div>
      ) : (
        <div className="rounded-xl border border-dashed border-border bg-muted/10 p-6 text-center space-y-2">
          <Radio className="size-8 mx-auto text-muted-foreground/50" />
          <p className="text-sm font-semibold text-foreground">
            {isAr ? 'لم يتم تشغيل أي فحص للشبكة بعد' : 'No network discovery scans have run yet'}
          </p>
          <p className="text-xs text-muted-foreground">
            {isAr
              ? 'قم بتشغيل فحص الشبكة التلقائي لعرض إحصاءات آخر فحص وتوزيع الـ IPs.'
              : 'Launch a network discovery scan to populate live scan analytics.'}
          </p>
          <Link href="/network/discovery" className="inline-block pt-1">
            <Button size="sm" className="gap-1.5">
              <Radio className="size-3.5" />
              {isAr ? 'بدء فحص الشبكة الآن' : 'Start Network Scan'}
            </Button>
          </Link>
        </div>
      )}

      {/* 2. Per-VLAN IP Allocation Matrix (Moved up as primary actionable matrix!) */}
      <div className="rounded-2xl border border-border/80 bg-card p-5 sm:p-6 shadow-sm space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border/60 pb-4">
          <div>
            <h2 className="font-bold text-lg text-foreground flex items-center gap-2">
              <Layers className="size-5 text-primary" />
              <span>
                {isAr
                  ? 'مصفوفة توزيع عناوين IP لكل VLAN (المستخدمة والفارغة)'
                  : 'Per-VLAN IP Allocation Matrix (Used & Free IPs)'}
              </span>
            </h2>
            <p className="text-xs text-muted-foreground mt-1">
              {isAr
                ? 'اختر الـ VLAN لمعرفة عدد العناوين المستخدمة والفارغة بالتفصيل بناءً على آخر فحص وجرد الشبكة.'
                : 'Select a VLAN to inspect used, reserved, and available IP addresses from the latest scan and inventory.'}
            </p>
          </div>

          <Link href="/network/vlans">
            <Button variant="outline" size="sm" className="text-xs gap-1.5">
              <Layers className="size-3.5" />
              <span>{isAr ? 'إدارة شبكات VLAN' : 'Manage VLANs'}</span>
            </Button>
          </Link>
        </div>

        {data.vlanMatrices.length === 0 ? (
          <div className="rounded-xl border border-dashed p-10 text-center text-muted-foreground text-sm space-y-2">
            <p className="font-medium text-foreground">
              {isAr ? 'لا توجد شبكات VLAN أو نطاقات فحص مضافة بعد' : 'No VLANs or scanned subnets available yet'}
            </p>
            <p className="text-xs">
              {isAr
                ? 'أضف شبكة VLAN بنطاق Subnet (مثل 192.168.1.0/24) أو قم بتشغيل فحص شبكة لتظهر المصفوفة تلقائياً.'
                : 'Add a VLAN with a CIDR subnet or run a network scan to inspect IP allocations.'}
            </p>
          </div>
        ) : (
          selectedVlan && (
            <div className="space-y-4">
              {/* VLAN Selector Tabs */}
              <div className="flex flex-wrap items-center gap-2">
                {data.vlanMatrices.map((vlan) => {
                  const active = vlan.key === selectedVlan.key;
                  return (
                    <button
                      key={vlan.key}
                      type="button"
                      onClick={() => {
                        setSelectedVlanKey(vlan.key);
                        setHoveredSlot(null);
                      }}
                      className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs transition-all ${
                        active
                          ? 'border-primary bg-primary text-primary-foreground font-semibold shadow-sm'
                          : 'border-border bg-secondary/40 text-foreground hover:bg-secondary'
                      }`}
                    >
                      <span>
                        {vlan.vlanNumber !== null
                          ? `VLAN ${vlan.vlanNumber} — ${vlan.name}`
                          : vlan.name}
                      </span>
                      <span
                        className={`font-mono text-[11px] px-1.5 py-0.5 rounded ${
                          active ? 'bg-primary-foreground/20 text-primary-foreground' : 'bg-background text-muted-foreground'
                        }`}
                      >
                        {vlan.cidr}
                      </span>
                      <span
                        className={`font-mono text-[11px] font-bold ${
                          active ? 'text-primary-foreground' : 'text-emerald-600 dark:text-emerald-400'
                        }`}
                      >
                        {vlan.usedCount}/{vlan.totalUsable}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* VLAN Summary Strip: Used vs Free vs Total */}
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div className="rounded-xl border border-border bg-secondary/20 p-3.5">
                  <div className="text-xs text-muted-foreground">
                    {isAr ? 'الشبكة / الـ VLAN المحدد' : 'Selected VLAN / Subnet'}
                  </div>
                  <div className="text-sm font-bold text-foreground mt-1 truncate">
                    {selectedVlan.vlanNumber !== null
                      ? `VLAN ${selectedVlan.vlanNumber} — ${selectedVlan.name}`
                      : selectedVlan.name}
                  </div>
                  <div className="font-mono text-xs text-primary mt-0.5">{selectedVlan.cidr}</div>
                </div>

                <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/5 p-3.5">
                  <div className="text-xs text-muted-foreground">
                    {isAr ? 'العناوين المستخدمة (محجوزة)' : 'Used / Allocated IPs'}
                  </div>
                  <div className="text-2xl font-extrabold text-emerald-600 dark:text-emerald-400 mt-0.5 font-mono">
                    {selectedVlan.usedCount}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {selectedVlan.utilizationPct}% {isAr ? 'نسبة الإشغال' : 'utilized'}
                  </div>
                </div>

                <div className="rounded-xl border border-sky-500/25 bg-sky-500/5 p-3.5">
                  <div className="text-xs text-muted-foreground">
                    {isAr ? 'العناوين الفارغة (المتاحة)' : 'Free / Available IPs'}
                  </div>
                  <div className="text-2xl font-extrabold text-sky-600 dark:text-sky-400 mt-0.5 font-mono">
                    {selectedVlan.freeCount}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {100 - selectedVlan.utilizationPct}% {isAr ? 'متاح للتوزيع' : 'available'}
                  </div>
                </div>

                <div className="rounded-xl border border-border bg-secondary/20 p-3.5">
                  <div className="text-xs text-muted-foreground">
                    {isAr ? 'إجمالي العناوين القابلة للاستخدام' : 'Total Usable Pool'}
                  </div>
                  <div className="text-2xl font-extrabold text-foreground mt-0.5 font-mono">
                    {selectedVlan.totalUsable}
                  </div>
                  <div className="text-[11px] text-muted-foreground font-mono">
                    {selectedVlan.gateway ? `GW: ${selectedVlan.gateway}` : 'RFC1918 Host Range'}
                  </div>
                </div>
              </div>

              {/* Filter & Legend Row */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-1.5 rounded-lg border border-border bg-secondary/30 p-1 text-xs">
                  <button
                    type="button"
                    onClick={() => setSlotFilter('ALL')}
                    className={`px-3 py-1 rounded-md transition-colors ${
                      slotFilter === 'ALL'
                        ? 'bg-primary text-primary-foreground font-semibold'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {isAr ? `الكل (${selectedVlan.totalUsable})` : `All (${selectedVlan.totalUsable})`}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSlotFilter('USED')}
                    className={`px-3 py-1 rounded-md transition-colors ${
                      slotFilter === 'USED'
                        ? 'bg-emerald-600 text-white font-semibold'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {isAr ? `المستخدمة (${selectedVlan.usedCount})` : `Used (${selectedVlan.usedCount})`}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSlotFilter('FREE')}
                    className={`px-3 py-1 rounded-md transition-colors ${
                      slotFilter === 'FREE'
                        ? 'bg-sky-600 text-white font-semibold'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {isAr ? `الفارغة (${selectedVlan.freeCount})` : `Free (${selectedVlan.freeCount})`}
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-3 text-[11px]">
                  <div className="flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-xs bg-sky-500" />
                    <span className="text-muted-foreground">
                      {isAr ? 'بوابة / سويتش' : 'Gateway / Infra'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-xs bg-emerald-500" />
                    <span className="text-muted-foreground">
                      {isAr ? 'مُستخدم (مُدار)' : 'Used (Managed)'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-xs bg-amber-500" />
                    <span className="text-muted-foreground">
                      {isAr ? 'مُكتشف (بدون عميل)' : 'Discovered (Unmanaged)'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-xs bg-rose-500" />
                    <span className="text-muted-foreground">
                      {isAr ? 'معزول / مرفوض' : 'Quarantined / Rejected'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-xs bg-secondary border border-border" />
                    <span className="text-muted-foreground">
                      {isAr ? 'فارغ ومتاح' : 'Free / Available'}
                    </span>
                  </div>
                </div>
              </div>

              {/* Interactive IP Heatmap Grid */}
              <div className="rounded-xl border border-border/70 bg-secondary/20 p-4 space-y-3">
                <div
                  className="grid grid-cols-8 sm:grid-cols-12 md:grid-cols-16 gap-1.5 max-h-[340px] overflow-y-auto p-0.5"
                  dir="ltr"
                >
                  {visibleSlots.map((slot) => {
                    const colorClass =
                      slot.status === 'GATEWAY'
                        ? 'bg-sky-500 text-white shadow-xs hover:bg-sky-600'
                        : slot.status === 'MANAGED'
                          ? 'bg-emerald-500 text-white shadow-xs hover:bg-emerald-600'
                          : slot.status === 'DISCOVERED'
                            ? 'bg-amber-500 text-white shadow-xs hover:bg-amber-600'
                            : slot.status === 'OFFLINE_HISTORY'
                              ? 'bg-slate-600 text-white shadow-xs hover:bg-slate-700'
                              : slot.status === 'RESERVED'
                                ? 'bg-indigo-500 text-white shadow-xs hover:bg-indigo-600'
                                : slot.status === 'QUARANTINED'
                                  ? 'bg-rose-500 text-white shadow-xs hover:bg-rose-600'
                                  : 'bg-background border border-border/70 text-muted-foreground hover:border-primary/50 hover:text-foreground';

                    const badge = (
                      <div
                        onMouseEnter={() => setHoveredSlot(slot)}
                        onClick={() => setHoveredSlot(slot)}
                        className={`h-7 rounded-md flex items-center justify-center font-mono text-[10px] font-bold cursor-pointer transition-all ${colorClass}`}
                        title={`${slot.ip} — ${slot.hostname || slot.status}`}
                      >
                        {slot.hostLabel}
                      </div>
                    );

                    return slot.deviceId ? (
                      <Link key={slot.ip} href={`/devices/${slot.deviceId}`}>
                        {badge}
                      </Link>
                    ) : (
                      <div key={slot.ip}>{badge}</div>
                    );
                  })}
                </div>

                {/* Hovered / Selected IP Inspector */}
                <div className="flex flex-wrap items-center justify-between gap-3 text-xs pt-3 border-t border-border/60">
                  {hoveredSlot ? (
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="font-mono font-bold text-foreground">
                        {hoveredSlot.ip}
                      </span>
                      <Badge
                        variant={hoveredSlot.status === 'UNVERIFIED_UNRESPONSIVE' ? 'outline' : 'secondary'}
                        className="text-[10px]"
                      >
                        {hoveredSlot.status === 'UNVERIFIED_UNRESPONSIVE'
                          ? isAr ? 'لم يستجب للفحص (غير مؤكد التفرغ دون DHCP)' : 'No ICMP/ARP Reply (Unverified without DHCP)'
                          : hoveredSlot.status === 'GATEWAY'
                            ? isAr ? 'بوابة / جهاز شبكة' : 'Gateway / Infra'
                            : hoveredSlot.status === 'MANAGED'
                              ? isAr ? 'مُستخدم ومُدار ومتصل' : 'Confirmed Active (Managed)'
                              : hoveredSlot.status === 'OFFLINE_HISTORY'
                                ? isAr ? 'مُكتشف سابقاً (غير متصل حالياً)' : 'Previously Known (Offline)'
                                : hoveredSlot.status === 'RESERVED'
                                  ? isAr ? 'عنوان محجوز' : 'Reserved IP'
                                  : hoveredSlot.status === 'QUARANTINED'
                                    ? isAr ? 'معزول / مرفوض' : 'Quarantined'
                                    : isAr ? 'مُستخدم (مُكتشف في الفحص)' : 'Confirmed Active (Discovered)'}
                      </Badge>
                      {hoveredSlot.hostname && (
                        <span className="text-foreground font-medium">
                          {hoveredSlot.hostname}
                        </span>
                      )}
                      {hoveredSlot.macAddress && (
                        <span className="font-mono text-muted-foreground">
                          MAC: {hoveredSlot.macAddress}
                        </span>
                      )}
                      {hoveredSlot.method && (
                        <span className="font-mono text-primary text-[11px]">
                          [{hoveredSlot.method}]
                        </span>
                      )}
                    </div>
                  ) : (
                    <span className="text-muted-foreground">
                      {isAr
                        ? 'مرّر المؤشر على أي مربع IP لمعرفة حالته وهل هو مستخدم أو فارغ (واضغط على الجهاز المُسجّل لفتح صفحته).'
                        : 'Hover over any IP block to inspect host details, MAC address, and availability.'}
                    </span>
                  )}
                  <span className="font-mono text-[11px] text-muted-foreground">
                    Subnet: {selectedVlan.cidr}
                  </span>
                </div>
              </div>
            </div>
          )
        )}
      </div>

      {/* 3. Middle Grid: OS Distribution (Latest Scan) + AD Domain Trust Posture */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* OS Distribution Donut Chart (Latest Scan) */}
        <div className="lg:col-span-5 rounded-2xl border border-border/80 bg-card p-5 sm:p-6 shadow-sm space-y-4">
          <div className="border-b border-border/60 pb-3">
            <h3 className="font-bold text-base text-foreground">
              {isAr ? 'توزيع أنظمة التشغيل (آخر فحص)' : 'OS Distribution (Latest Scan)'}
            </h3>
            <p className="text-xs text-muted-foreground">
              {data.activeScan
                ? isAr
                  ? `الأجهزة المكتشفة في فحص ${data.activeScan.cidr}`
                  : `Endpoints detected in scan ${data.activeScan.cidr}`
                : isAr
                  ? 'بيانات الأسطول الحالية'
                  : 'Current inventory breakdown'}
            </p>
          </div>

          {data.osDistribution.totalNodes === 0 ? (
            <div className="py-10 text-center text-xs text-muted-foreground">
              {isAr ? 'لا توجد أجهزة في الفحص المحدد بعد.' : 'No endpoints recorded in the selected scan.'}
            </div>
          ) : (
            <div className="flex flex-col sm:flex-row items-center justify-around gap-6 pt-2">
              <div className="relative flex items-center justify-center">
                <svg viewBox="0 0 160 160" className="w-36 h-36 -rotate-90">
                  <circle
                    cx="80"
                    cy="80"
                    r="60"
                    className="stroke-secondary fill-none"
                    strokeWidth="20"
                  />
                  {osSegments.map((seg) => (
                    <circle
                      key={seg.key}
                      cx="80"
                      cy="80"
                      r="60"
                      fill="none"
                      stroke={seg.color}
                      strokeWidth="20"
                      strokeDasharray={`${seg.length} ${circumference}`}
                      strokeDashoffset={seg.offset}
                    />
                  ))}
                </svg>
                <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
                  <span className="text-2xl font-extrabold text-foreground">
                    {data.osDistribution.totalNodes}
                  </span>
                  <span className="text-[10px] font-mono text-muted-foreground uppercase">
                    {isAr ? 'جهاز' : 'Nodes'}
                  </span>
                </div>
              </div>

              <div className="space-y-2.5 flex-1 min-w-[160px] text-xs">
                {data.osDistribution.slices.map((item) => (
                  <div key={item.key} className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span
                        className="h-2.5 w-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: item.color }}
                      />
                      <span className="text-foreground truncate max-w-[150px] font-medium">
                        {item.name}
                      </span>
                    </div>
                    <span className="font-mono text-muted-foreground font-semibold">
                      {item.pct}% ({item.count})
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* AD Trust Posture (Latest Scan) */}
        <div className="lg:col-span-3 rounded-2xl border border-border/80 bg-card p-5 sm:p-6 shadow-sm space-y-4">
          <div className="border-b border-border/60 pb-3">
            <h3 className="font-bold text-base text-foreground">
              {isAr ? 'مؤشر أمان الدومين (آخر فحص)' : 'AD Trust Posture (Latest Scan)'}
            </h3>
            <p className="text-xs text-muted-foreground">
              {isAr ? 'نسبة الأجهزة المنضمة للدومين من آخر فحص' : 'Domain-joined ratio in latest scan'}
            </p>
          </div>

          <div className="flex flex-col items-center justify-center py-2 space-y-3">
            <div className="relative flex items-center justify-center">
              <svg viewBox="0 0 120 120" className="w-28 h-28 -rotate-90">
                <circle
                  cx="60"
                  cy="60"
                  r="45"
                  className="stroke-secondary fill-none"
                  strokeWidth="12"
                />
                <circle
                  cx="60"
                  cy="60"
                  r="45"
                  className={`fill-none ${
                    data.domainPosture.status === 'HEALTHY'
                      ? 'stroke-emerald-500'
                      : data.domainPosture.status === 'ATTENTION'
                        ? 'stroke-amber-500'
                        : data.domainPosture.status === 'CRITICAL'
                          ? 'stroke-rose-500'
                          : 'stroke-muted'
                  }`}
                  strokeWidth="12"
                  strokeDasharray={gaugeCirc}
                  strokeDashoffset={gaugeDashOffset}
                  strokeLinecap="round"
                />
              </svg>

              <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
                <span className="text-2xl font-extrabold text-foreground">
                  {data.domainPosture.scorePct}%
                </span>
                <span className="text-[9px] font-mono text-muted-foreground font-bold uppercase">
                  {data.domainPosture.status}
                </span>
              </div>
            </div>

            <div className="text-center space-y-1">
              <h4 className="font-bold text-sm text-foreground">
                {isAr
                  ? `${data.domainPosture.workgroupOrUnknownCount} جهاز غير منضم للدومين`
                  : `${data.domainPosture.workgroupOrUnknownCount} Devices Not Domain-Joined`}
              </h4>
              <p className="text-xs text-muted-foreground">
                {isAr
                  ? `منضم: ${data.domainPosture.joinedCount} من إجمالي ${data.domainPosture.totalNodes}`
                  : `Joined: ${data.domainPosture.joinedCount} of ${data.domainPosture.totalNodes} endpoints`}
              </p>
            </div>

            <Link
              href="/active-directory/domain-join"
              className="w-full flex items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground shadow-xs hover:bg-primary/90 transition-all"
            >
              <ShieldCheck className="size-4" />
              <span>{isAr ? 'إدارة انضمام الدومين' : 'Domain Join Console'}</span>
            </Link>
          </div>
        </div>

        {/* Switch Port Capacity (Live DB) */}
        <div className="lg:col-span-4 rounded-2xl border border-border/80 bg-card p-5 sm:p-6 shadow-sm space-y-4">
          <div className="border-b border-border/60 pb-3 flex items-center justify-between gap-2">
            <div>
              <h3 className="font-bold text-base text-foreground">
                {isAr ? 'إشغال منافذ السويتشات' : 'Switch Port Capacity'}
              </h3>
              <p className="text-xs text-muted-foreground">
                {isAr ? 'بيانات حية من أجهزة الشبكة المسجلة' : 'Live capacity from registered switches'}
              </p>
            </div>
            <Link href="/network/infrastructure" className="text-xs text-primary hover:underline">
              {isAr ? 'إدارة' : 'Manage'}
            </Link>
          </div>

          {data.switches.length === 0 ? (
            <div className="py-10 text-center space-y-2 text-xs text-muted-foreground">
              <Server className="size-8 mx-auto opacity-30" />
              <p>{isAr ? 'لا توجد سويتشات مسجلة في البنية التحتية بعد.' : 'No switches registered yet.'}</p>
              <Link href="/network/infrastructure" className="inline-block text-primary hover:underline">
                {isAr ? 'إضافة سويتش Cisco' : 'Add Network Device'}
              </Link>
            </div>
          ) : (
            <div className="space-y-3 max-h-[260px] overflow-y-auto">
              {data.switches.map((sw) => (
                <div
                  key={sw.id}
                  className="rounded-xl border border-border/70 bg-secondary/30 p-3.5 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <h4 className="font-bold text-xs text-foreground truncate">{sw.name}</h4>
                      <p className="font-mono text-[11px] text-muted-foreground">{sw.ip}</p>
                    </div>
                    <span className="font-mono text-xs font-bold text-emerald-500 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded-md shrink-0">
                      {sw.utilization}%
                    </span>
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px] font-mono text-muted-foreground">
                      <span>{isAr ? 'المنافذ النشطة:' : 'Active Ports:'}</span>
                      <strong className="text-foreground">
                        {sw.activePorts} / {sw.totalPorts}
                      </strong>
                    </div>
                    <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-secondary">
                      <div
                        className="bg-primary transition-all duration-500"
                        style={{ width: `${sw.utilization}%` }}
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 4. Historical Discovery Runs Chart (Real DB Data) */}
      <div className="rounded-2xl border border-border/80 bg-card p-5 sm:p-6 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 pb-4">
          <div>
            <h3 className="font-bold text-base text-foreground flex items-center gap-2">
              <TrendingUp className="size-4 text-emerald-500" />
              <span>
                {isAr ? 'سجل نتائج الفحوصات المتتالية' : 'Discovery Scan Response History'}
              </span>
            </h3>
            <p className="text-xs text-muted-foreground">
              {isAr
                ? 'عدد الأجهزة المستجيبة فعلياً عبر آخر الفحوصات المنفذة على الشبكة.'
                : 'Responsive endpoints detected across recent network discovery runs.'}
            </p>
          </div>
          <span className="font-mono text-xs text-muted-foreground">
            {isAr ? `آخر ${history.length} فحوصات` : `Last ${history.length} runs`}
          </span>
        </div>

        {history.length === 0 ? (
          <div className="py-10 text-center text-xs text-muted-foreground">
            {isAr ? 'لا يوجد سجل فحوصات للرسم البياني بعد.' : 'Run at least one discovery scan to render history.'}
          </div>
        ) : (
          <div className="relative w-full pt-2">
            <svg
              viewBox={`0 0 ${chartWidth} ${chartHeight}`}
              className="w-full h-40 sm:h-48 overflow-visible"
              preserveAspectRatio="none"
            >
              <defs>
                <linearGradient id="scanRespGrad" x1="0%" y1="0%" x2="0%" y2="100%">
                  <stop offset="0%" stopColor="#10b981" stopOpacity="0.35" />
                  <stop offset="100%" stopColor="#10b981" stopOpacity="0.0" />
                </linearGradient>
              </defs>

              {[0, 0.25, 0.5, 0.75, 1].map((ratio, i) => {
                const y = getScanY(maxScanHosts * ratio);
                return (
                  <line
                    key={i}
                    x1="0"
                    y1={y}
                    x2={chartWidth}
                    y2={y}
                    stroke="currentColor"
                    className="text-border/40"
                    strokeDasharray="4 4"
                    strokeWidth="1"
                  />
                );
              })}

              {respondedArea && <path d={respondedArea} fill="url(#scanRespGrad)" />}
              {history.length > 1 && (
                <path
                  d={respondedPath}
                  fill="none"
                  stroke="#10b981"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                />
              )}

              {history.map((pt, i) => (
                <circle
                  key={pt.id}
                  cx={getScanX(i)}
                  cy={getScanY(pt.hostsResponded)}
                  r={hoveredScanIdx === i ? 6 : 4}
                  className="fill-emerald-500 stroke-background stroke-2 transition-all cursor-pointer"
                  onMouseEnter={() => setHoveredScanIdx(i)}
                  onMouseLeave={() => setHoveredScanIdx(null)}
                />
              ))}
            </svg>

            <div className="flex justify-between pt-2 text-[10px] font-mono text-muted-foreground border-t border-border/40">
              {history.map((pt) => (
                <span key={pt.id} className="truncate max-w-[90px]">
                  {pt.cidr}
                </span>
              ))}
            </div>

            {hoveredScanIdx !== null && history[hoveredScanIdx] && (
              <div className="absolute top-2 left-1/2 -translate-x-1/2 rounded-xl border border-border bg-card/95 p-3 shadow-xl backdrop-blur-md text-xs space-y-1">
                <div className="font-bold text-foreground">
                  {history[hoveredScanIdx]!.scopeName} ({history[hoveredScanIdx]!.cidr})
                </div>
                <div className="text-emerald-500 font-mono">
                  {isAr ? 'أجهزة مستجيبة:' : 'Responded:'} {history[hoveredScanIdx]!.hostsResponded} /{' '}
                  {history[hoveredScanIdx]!.hostsChecked}
                </div>
                <div className="text-muted-foreground text-[11px]">
                  {timeAgo(new Date(history[hoveredScanIdx]!.createdAt))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
