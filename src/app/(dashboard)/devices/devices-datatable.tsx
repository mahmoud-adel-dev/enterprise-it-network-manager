'use client';

import { useMemo, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useLanguage } from '@/lib/i18n/language-context';
import { timeAgo } from '@/lib/utils';
import {
  approveDeviceAction,
  deleteDeviceAction,
  rejectDeviceAction,
  unblockDeviceAction,
} from './[id]/actions';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Eye,
  FilterX,
  Loader2,
  Monitor,
  MoreHorizontal,
  Package,
  Radio,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Wifi,
  WifiOff,
  XCircle,
} from 'lucide-react';

export interface DeviceTableRow {
  id: string;
  hostname: string;
  fqdn: string | null;
  ipAddress: string | null;
  macAddress: string | null;
  osClassification: string | null;
  osBuild: string | null;
  operatingSystem: string | null;
  onlineStatus: string;
  managementStatus: string;
  domainStatus: string;
  domainName: string | null;
  approvalStatus: string;
  agentInstalled: boolean;
  agentVersion: string | null;
  lastSeenAt: string | null;
}

export interface RecentScanOption {
  id: string;
  scopeName: string;
  cidr: string;
  status: string;
  hostsResponded: number;
  createdAt: string;
  ips: string[];
  macs: string[];
}

interface DevicesDataTableProps {
  devices: DeviceTableRow[];
  recentScans: RecentScanOption[];
  initialFilters?: {
    q?: string;
    os?: string;
    status?: string;
    domain?: string;
    approval?: string;
    scanId?: string;
  };
}

type SortKey = 'hostname' | 'ipAddress' | 'osClassification' | 'onlineStatus' | 'managementStatus' | 'lastSeenAt';

export function DevicesDataTable({
  devices,
  recentScans,
  initialFilters,
}: DevicesDataTableProps) {
  const router = useRouter();
  const { lang } = useLanguage();
  const isAr = lang === 'ar';

  const [selectedScanId, setSelectedScanId] = useState<string>(initialFilters?.scanId ?? '');
  const [search, setSearch] = useState<string>(initialFilters?.q ?? '');
  const [osFilter, setOsFilter] = useState<string>(initialFilters?.os ?? '');
  const [statusFilter, setStatusFilter] = useState<string>(initialFilters?.status ?? '');
  const [domainFilter, setDomainFilter] = useState<string>(initialFilters?.domain ?? '');
  const [approvalFilter, setApprovalFilter] = useState<string>(initialFilters?.approval ?? '');
  const [managementFilter, setManagementFilter] = useState<string>('');

  const [sortKey, setSortKey] = useState<SortKey>('lastSeenAt');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(25);

  const [isPending, startTransition] = useTransition();
  const [busyDeviceId, setBusyDeviceId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const activeScan = useMemo(
    () => recentScans.find((s) => s.id === selectedScanId) ?? null,
    [recentScans, selectedScanId]
  );

  const filteredDevices = useMemo(() => {
    const q = search.trim().toLowerCase();
    const scanIpSet = activeScan ? new Set(activeScan.ips) : null;
    const scanMacSet = activeScan ? new Set(activeScan.macs.map((m) => m.toUpperCase())) : null;

    return devices.filter((d) => {
      if (activeScan) {
        const matchesIp = d.ipAddress ? scanIpSet!.has(d.ipAddress) : false;
        const matchesMac = d.macAddress ? scanMacSet!.has(d.macAddress.toUpperCase()) : false;
        if (!matchesIp && !matchesMac) return false;
      }

      if (q) {
        const hay = [d.hostname, d.fqdn, d.ipAddress, d.macAddress, d.operatingSystem]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }

      if (osFilter) {
        const osText = (d.operatingSystem ?? '').toLowerCase();
        const matchesCls = (d.osClassification ?? '') === osFilter;
        const matchesText =
          (osFilter === 'windows11' && osText.includes('windows 11')) ||
          (osFilter === 'windows10' && osText.includes('windows 10')) ||
          (osFilter === 'windowsserver' && osText.includes('windows server'));
        if (!matchesCls && !matchesText) return false;
      }
      if (statusFilter && d.onlineStatus !== statusFilter) return false;
      if (domainFilter && d.domainStatus !== domainFilter) return false;
      if (approvalFilter && d.approvalStatus !== approvalFilter) return false;
      if (managementFilter && d.managementStatus !== managementFilter) return false;

      return true;
    });
  }, [
    devices,
    activeScan,
    search,
    osFilter,
    statusFilter,
    domainFilter,
    approvalFilter,
    managementFilter,
  ]);

  const sortedDevices = useMemo(() => {
    const copy = [...filteredDevices];
    copy.sort((a, b) => {
      let cmp = 0;
      if (sortKey === 'lastSeenAt') {
        const ta = a.lastSeenAt ? new Date(a.lastSeenAt).getTime() : 0;
        const tb = b.lastSeenAt ? new Date(b.lastSeenAt).getTime() : 0;
        cmp = ta - tb;
      } else if (sortKey === 'ipAddress') {
        const ipNum = (ip: string | null) => {
          if (!ip) return 0;
          const parts = ip.split('.').map(Number);
          return parts.length === 4 ? ((parts[0]! << 24) >>> 0) + (parts[1]! << 16) + (parts[2]! << 8) + parts[3]! : 0;
        };
        cmp = ipNum(a.ipAddress) - ipNum(b.ipAddress);
      } else {
        const va = (a[sortKey] ?? '').toString().toLowerCase();
        const vb = (b[sortKey] ?? '').toString().toLowerCase();
        cmp = va.localeCompare(vb);
      }
      return sortDir === 'asc' ? cmp : -cmp;
    });
    return copy;
  }, [filteredDevices, sortKey, sortDir]);

  const totalPages = Math.max(1, Math.ceil(sortedDevices.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const paginatedDevices = sortedDevices.slice((safePage - 1) * pageSize, safePage * pageSize);

  const hasActiveFilters = Boolean(
    selectedScanId ||
      search ||
      osFilter ||
      statusFilter ||
      domainFilter ||
      approvalFilter ||
      managementFilter
  );

  const resetFilters = () => {
    setSelectedScanId('');
    setSearch('');
    setOsFilter('');
    setStatusFilter('');
    setDomainFilter('');
    setApprovalFilter('');
    setManagementFilter('');
    setPage(1);
  };

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'lastSeenAt' ? 'desc' : 'asc');
    }
    setPage(1);
  };

  const runAction = (
    deviceId: string,
    fn: () => Promise<{ success: boolean; error?: string; message?: string }>
  ) => {
    setFeedback(null);
    setBusyDeviceId(deviceId);
    startTransition(async () => {
      try {
        const res = await fn();
        if (res.success) {
          setFeedback({ type: 'success', text: res.message || (isAr ? 'تم تنفيذ الإجراء بنجاح.' : 'Action completed.') });
          router.refresh();
        } else {
          setFeedback({ type: 'error', text: res.error || (isAr ? 'تعذر تنفيذ الإجراء.' : 'Action failed.') });
        }
      } finally {
        setBusyDeviceId(null);
      }
    });
  };

  const renderSortIcon = (key: SortKey) => {
    if (sortKey !== key) return <ArrowUpDown className="size-3 opacity-40" />;
    return sortDir === 'asc' ? <ArrowUp className="size-3 text-primary" /> : <ArrowDown className="size-3 text-primary" />;
  };

  const onlineBadge = (status: string) => {
    if (status === 'ONLINE') {
      return (
        <Badge variant="success" className="gap-1">
          <Wifi className="size-2.5" />
          {isAr ? 'متصل' : 'Online'}
        </Badge>
      );
    }
    if (status === 'OFFLINE') {
      return (
        <Badge variant="destructive" className="gap-1">
          <WifiOff className="size-2.5" />
          {isAr ? 'غير متصل' : 'Offline'}
        </Badge>
      );
    }
    return <Badge variant="outline">{isAr ? 'غير معروف' : 'Unknown'}</Badge>;
  };

  const managementBadge = (status: string) => {
    const map: Record<string, { labelAr: string; labelEn: string; variant: 'success' | 'warning' | 'destructive' | 'outline' | 'secondary' }> = {
      MANAGED: { labelAr: 'مُدار', labelEn: 'Managed', variant: 'success' },
      PENDING_APPROVAL: { labelAr: 'بانتظار الاعتماد', labelEn: 'Pending', variant: 'warning' },
      UNMANAGED: { labelAr: 'غير مُدار', labelEn: 'Unmanaged', variant: 'outline' },
      DISCOVERED: { labelAr: 'مُكتشف', labelEn: 'Discovered', variant: 'secondary' },
      QUARANTINED: { labelAr: 'معزول', labelEn: 'Quarantined', variant: 'destructive' },
      RETIRED: { labelAr: 'متقاعد', labelEn: 'Retired', variant: 'outline' },
    };
    const item = map[status] ?? { labelAr: status, labelEn: status, variant: 'outline' as const };
    return <Badge variant={item.variant}>{isAr ? item.labelAr : item.labelEn}</Badge>;
  };

  return (
    <div className="p-6 space-y-5 max-w-full">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Monitor className="size-6 text-primary" />
            {isAr ? 'الأجهزة ونقاط النهاية' : 'Devices'}
          </h1>
          <p className="text-muted-foreground text-sm mt-0.5">
            {isAr
              ? `عرض ${sortedDevices.length.toLocaleString()} من إجمالي ${devices.length.toLocaleString()} جهاز`
              : `Showing ${sortedDevices.length.toLocaleString()} of ${devices.length.toLocaleString()} total devices`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link href="/network/discovery">
            <Button variant="outline" size="sm" className="gap-1.5">
              <Radio className="size-4 text-primary" />
              {isAr ? 'فحص الشبكة' : 'Network Discovery'}
            </Button>
          </Link>
          <Link href="/devices/pending">
            <Button variant="outline" size="sm" className="gap-1.5">
              <Clock className="size-4" />
              {isAr ? 'بانتظار الاعتماد' : 'Pending Approval'}
            </Button>
          </Link>
        </div>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`p-3.5 rounded-xl border text-sm flex items-center justify-between gap-3 ${
            feedback.type === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-600 dark:text-emerald-400'
              : 'bg-destructive/10 border-destructive/25 text-destructive'
          }`}
        >
          <div className="flex items-center gap-2">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="size-4 shrink-0" />
            ) : (
              <XCircle className="size-4 shrink-0" />
            )}
            <span>{feedback.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-xs underline opacity-80 hover:opacity-100"
          >
            {isAr ? 'إغلاق' : 'Dismiss'}
          </button>
        </div>
      )}

      {/* Top Discovery Scan Filter Bar (Last 5 Scans) */}
      <div className="rounded-xl border border-border bg-card/80 p-4 space-y-3 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <div className="p-2 rounded-lg bg-primary/10 text-primary">
              <Radio className="size-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-foreground">
                {isAr ? 'تصفية الأجهزة حسب فحص الشبكة (آخر 5 فحوصات)' : 'Filter by Discovery Scan (Last 5 Scans)'}
              </h2>
              <p className="text-xs text-muted-foreground">
                {isAr
                  ? 'اختر أي فحص من القائمة لعرض الأجهزة التي تم رصدها خلال ذلك الفحص فقط.'
                  : 'Select a recent scan run to display only devices detected during that scan.'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 min-w-[260px]">
            <select
              aria-label={isAr ? 'اختر الفحص' : 'Select discovery scan'}
              value={selectedScanId}
              onChange={(e) => {
                setSelectedScanId(e.target.value);
                setPage(1);
              }}
              className="h-9 w-full px-3 rounded-lg border border-input bg-background text-sm focus:outline-none focus:ring-2 focus:ring-ring/50"
            >
              <option value="">
                {isAr ? `جميع الأجهزة (${devices.length})` : `All Devices (${devices.length})`}
              </option>
              {recentScans.map((scan, index) => (
                <option key={scan.id} value={scan.id}>
                  #{index + 1} — {scan.scopeName} ({scan.cidr}) • {scan.hostsResponded}{' '}
                  {isAr ? 'جهاز' : 'hosts'} • {timeAgo(new Date(scan.createdAt))}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Quick-Click Pills for Last 5 Scans */}
        {recentScans.length > 0 && (
          <div className="flex flex-wrap gap-2 pt-1">
            <button
              type="button"
              onClick={() => {
                setSelectedScanId('');
                setPage(1);
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-all ${
                !selectedScanId
                  ? 'border-primary bg-primary text-primary-foreground shadow-xs'
                  : 'border-border bg-background text-muted-foreground hover:text-foreground hover:bg-secondary/60'
              }`}
            >
              <span>{isAr ? 'الكل' : 'All'}</span>
              <span className="font-mono text-[11px] opacity-80">({devices.length})</span>
            </button>

            {recentScans.map((scan) => {
              const isSelected = selectedScanId === scan.id;
              return (
                <button
                  key={scan.id}
                  type="button"
                  onClick={() => {
                    setSelectedScanId(isSelected ? '' : scan.id);
                    setPage(1);
                  }}
                  className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs transition-all ${
                    isSelected
                      ? 'border-primary bg-primary/15 text-primary font-semibold shadow-xs'
                      : 'border-border bg-background text-muted-foreground hover:text-foreground hover:bg-secondary/50'
                  }`}
                >
                  <span
                    className={`size-1.5 rounded-full ${
                      scan.status === 'COMPLETED'
                        ? 'bg-emerald-500'
                        : scan.status === 'FAILED'
                          ? 'bg-destructive'
                          : 'bg-amber-500 animate-pulse'
                    }`}
                  />
                  <span className="truncate max-w-[190px]">{scan.scopeName}</span>
                  <span className="font-mono text-[11px] opacity-80">{scan.cidr}</span>
                  <Badge variant="secondary" className="text-[10px] px-1.5 py-0 font-mono">
                    {scan.hostsResponded}
                  </Badge>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* DataTable Instant Multi-Filters */}
      <div className="rounded-xl border border-border bg-card/60 p-3.5 flex flex-wrap items-center gap-2.5">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="absolute start-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
          <input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder={isAr ? 'بحث باسم الجهاز، IP، MAC...' : 'Search hostname, IP, MAC...'}
            className="ps-9 pe-3 h-9 rounded-lg border border-input bg-background text-sm w-full focus:outline-none focus:ring-2 focus:ring-ring/50"
          />
        </div>

        <div className="flex items-center gap-1.5 text-xs text-muted-foreground px-1">
          <SlidersHorizontal className="size-3.5" />
        </div>

        <select
          value={osFilter}
          onChange={(e) => {
            setOsFilter(e.target.value);
            setPage(1);
          }}
          className="h-9 px-3 rounded-lg border border-input bg-background text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-ring/50"
        >
          <option value="">{isAr ? 'كل الأنظمة (OS)' : 'All OS'}</option>
          <option value="windows10">Windows 10</option>
          <option value="windows11">Windows 11</option>
          <option value="windowsserver">Windows Server</option>
        </select>

        <select
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setPage(1);
          }}
          className="h-9 px-3 rounded-lg border border-input bg-background text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-ring/50"
        >
          <option value="">{isAr ? 'كل الحالات' : 'All Status'}</option>
          <option value="ONLINE">{isAr ? 'متصل (Online)' : 'Online'}</option>
          <option value="OFFLINE">{isAr ? 'غير متصل (Offline)' : 'Offline'}</option>
          <option value="UNKNOWN">{isAr ? 'غير معروف' : 'Unknown'}</option>
        </select>

        <select
          value={managementFilter}
          onChange={(e) => {
            setManagementFilter(e.target.value);
            setPage(1);
          }}
          className="h-9 px-3 rounded-lg border border-input bg-background text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-ring/50"
        >
          <option value="">{isAr ? 'حالة الإدارة' : 'All Management'}</option>
          <option value="MANAGED">{isAr ? 'مُدار (Managed)' : 'Managed'}</option>
          <option value="DISCOVERED">{isAr ? 'مُكتشف (Discovered)' : 'Discovered'}</option>
          <option value="PENDING_APPROVAL">{isAr ? 'بانتظار الاعتماد' : 'Pending Approval'}</option>
          <option value="UNMANAGED">{isAr ? 'غير مُدار' : 'Unmanaged'}</option>
          <option value="QUARANTINED">{isAr ? 'معزول' : 'Quarantined'}</option>
        </select>

        <select
          value={domainFilter}
          onChange={(e) => {
            setDomainFilter(e.target.value);
            setPage(1);
          }}
          className="h-9 px-3 rounded-lg border border-input bg-background text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-ring/50"
        >
          <option value="">{isAr ? 'حالة الدومين' : 'All Domain Status'}</option>
          <option value="DOMAIN_JOINED">{isAr ? 'منضم للدومين' : 'Domain Joined'}</option>
          <option value="WORKGROUP">{isAr ? 'مجموعة عمل (Workgroup)' : 'Workgroup'}</option>
          <option value="UNKNOWN">{isAr ? 'غير معروف' : 'Unknown'}</option>
        </select>

        <select
          value={approvalFilter}
          onChange={(e) => {
            setApprovalFilter(e.target.value);
            setPage(1);
          }}
          className="h-9 px-3 rounded-lg border border-input bg-background text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-ring/50"
        >
          <option value="">{isAr ? 'كل الاعتمادات' : 'All Approval'}</option>
          <option value="PENDING">{isAr ? 'معلق (Pending)' : 'Pending'}</option>
          <option value="APPROVED">{isAr ? 'معتمد (Approved)' : 'Approved'}</option>
          <option value="REJECTED">{isAr ? 'مرفوض (Rejected)' : 'Rejected'}</option>
        </select>

        {hasActiveFilters && (
          <Button type="button" variant="ghost" size="sm" onClick={resetFilters} className="gap-1.5 text-xs">
            <FilterX className="size-3.5" />
            {isAr ? 'إعادة ضبط' : 'Reset'}
          </Button>
        )}
      </div>

      {/* DataTable */}
      <div className="border rounded-xl overflow-hidden bg-card shadow-xs">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/40 text-xs text-muted-foreground">
                <th className="text-start px-4 py-3 font-medium">
                  <button
                    type="button"
                    onClick={() => toggleSort('hostname')}
                    className="inline-flex items-center gap-1.5 hover:text-foreground transition-colors"
                  >
                    <span>{isAr ? 'اسم الجهاز' : 'Hostname'}</span>
                    {renderSortIcon('hostname')}
                  </button>
                </th>
                <th className="text-start px-4 py-3 font-medium">
                  <button
                    type="button"
                    onClick={() => toggleSort('ipAddress')}
                    className="inline-flex items-center gap-1.5 hover:text-foreground transition-colors"
                  >
                    <span>{isAr ? 'عنوان IP / MAC' : 'IP / MAC Address'}</span>
                    {renderSortIcon('ipAddress')}
                  </button>
                </th>
                <th className="text-start px-4 py-3 font-medium">
                  <button
                    type="button"
                    onClick={() => toggleSort('osClassification')}
                    className="inline-flex items-center gap-1.5 hover:text-foreground transition-colors"
                  >
                    <span>{isAr ? 'نظام التشغيل' : 'OS'}</span>
                    {renderSortIcon('osClassification')}
                  </button>
                </th>
                <th className="text-start px-4 py-3 font-medium">
                  <button
                    type="button"
                    onClick={() => toggleSort('onlineStatus')}
                    className="inline-flex items-center gap-1.5 hover:text-foreground transition-colors"
                  >
                    <span>{isAr ? 'الاتصال' : 'Status'}</span>
                    {renderSortIcon('onlineStatus')}
                  </button>
                </th>
                <th className="text-start px-4 py-3 font-medium">
                  <button
                    type="button"
                    onClick={() => toggleSort('managementStatus')}
                    className="inline-flex items-center gap-1.5 hover:text-foreground transition-colors"
                  >
                    <span>{isAr ? 'الإدارة' : 'Management'}</span>
                    {renderSortIcon('managementStatus')}
                  </button>
                </th>
                <th className="text-start px-4 py-3 font-medium">{isAr ? 'الدومين' : 'Domain'}</th>
                <th className="text-start px-4 py-3 font-medium">{isAr ? 'العميل' : 'Agent'}</th>
                <th className="text-start px-4 py-3 font-medium">
                  <button
                    type="button"
                    onClick={() => toggleSort('lastSeenAt')}
                    className="inline-flex items-center gap-1.5 hover:text-foreground transition-colors"
                  >
                    <span>{isAr ? 'آخر ظهور' : 'Last Seen'}</span>
                    {renderSortIcon('lastSeenAt')}
                  </button>
                </th>
                <th className="text-end px-4 py-3 font-medium">{isAr ? 'التفاصيل والإجراءات' : 'Actions'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {paginatedDevices.length === 0 ? (
                <tr>
                  <td colSpan={9} className="text-center py-16 text-muted-foreground">
                    <Monitor className="size-8 mx-auto mb-2 opacity-30" />
                    <p className="font-medium text-foreground">
                      {isAr ? 'لا توجد أجهزة مطابقة للتصفية الحالية' : 'No devices match the current filters'}
                    </p>
                    <p className="text-xs mt-1">
                      {isAr
                        ? 'جرب تغيير الفحص المختار أو إعادة ضبط فلاتر البحث.'
                        : 'Try selecting another scan or resetting your filters.'}
                    </p>
                  </td>
                </tr>
              ) : (
                paginatedDevices.map((device) => {
                  const isRowBusy = isPending && busyDeviceId === device.id;
                  return (
                    <tr key={device.id} className="hover:bg-muted/20 transition-colors">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-foreground">{device.hostname}</div>
                        {device.fqdn && <div className="text-xs text-muted-foreground">{device.fqdn}</div>}
                      </td>

                      <td className="px-4 py-3 font-mono text-xs">
                        <div className="text-foreground">{device.ipAddress ?? '—'}</div>
                        {device.macAddress && (
                          <div className="text-[11px] text-muted-foreground">{device.macAddress}</div>
                        )}
                      </td>

                      <td className="px-4 py-3 text-xs text-muted-foreground">
                        <div>{device.operatingSystem || device.osClassification || (isAr ? 'غير معروف' : 'Unknown')}</div>
                        {device.osBuild && (
                          <div className="text-[11px] text-muted-foreground/70">Build {device.osBuild}</div>
                        )}
                      </td>

                      <td className="px-4 py-3">{onlineBadge(device.onlineStatus)}</td>
                      <td className="px-4 py-3">{managementBadge(device.managementStatus)}</td>

                      <td className="px-4 py-3 text-xs">
                        {device.domainName ?? (device.domainStatus === 'WORKGROUP' ? 'Workgroup' : '—')}
                      </td>

                      <td className="px-4 py-3">
                        {device.agentInstalled ? (
                          <Badge variant="success" className="text-xs font-mono">
                            v{device.agentVersion}
                          </Badge>
                        ) : (
                          <span className="text-xs text-muted-foreground">
                            {isAr ? 'بدون عميل' : 'No agent'}
                          </span>
                        )}
                      </td>

                      <td className="px-4 py-3 text-xs text-muted-foreground whitespace-nowrap">
                        {device.lastSeenAt ? timeAgo(new Date(device.lastSeenAt)) : isAr ? 'أبداً' : 'Never'}
                      </td>

                      <td className="px-4 py-3">
                        <div className="flex items-center justify-end gap-2">
                          {/* View Details Button */}
                          <Link href={`/devices/${device.id}`}>
                            <Button variant="outline" size="sm" className="gap-1.5 h-8 text-xs">
                              <Eye className="size-3.5 text-primary" />
                              <span>{isAr ? 'التفاصيل' : 'Details'}</span>
                            </Button>
                          </Link>

                          {/* Actions Dropdown Button */}
                          <DropdownMenu.Root dir={isAr ? 'rtl' : 'ltr'}>
                            <DropdownMenu.Trigger asChild>
                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                className="gap-1.5 h-8 text-xs"
                                disabled={isRowBusy}
                              >
                                {isRowBusy ? (
                                  <Loader2 className="size-3.5 animate-spin" />
                                ) : (
                                  <MoreHorizontal className="size-3.5" />
                                )}
                                <span>{isAr ? 'إجراءات' : 'Actions'}</span>
                              </Button>
                            </DropdownMenu.Trigger>

                            <DropdownMenu.Portal>
                              <DropdownMenu.Content
                                align="end"
                                sideOffset={6}
                                className="z-50 min-w-[205px] rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-xl animate-in fade-in zoom-in-95"
                              >
                                <DropdownMenu.Item asChild>
                                  <Link
                                    href={`/devices/${device.id}`}
                                    className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs hover:bg-accent cursor-pointer outline-none"
                                  >
                                    <Eye className="size-3.5 text-primary" />
                                    <span>{isAr ? 'فتح لوحة تحكم الجهاز' : 'Open Device Control Panel'}</span>
                                  </Link>
                                </DropdownMenu.Item>

                                {device.approvalStatus !== 'APPROVED' && (
                                  <DropdownMenu.Item
                                    onSelect={() => runAction(device.id, () => approveDeviceAction(device.id))}
                                    className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 cursor-pointer outline-none"
                                  >
                                    <CheckCircle2 className="size-3.5" />
                                    <span>{isAr ? 'اعتماد الجهاز وإدارته' : 'Approve & Manage'}</span>
                                  </DropdownMenu.Item>
                                )}

                                {(device.approvalStatus === 'REJECTED' || device.managementStatus === 'QUARANTINED') && (
                                  <DropdownMenu.Item
                                    onSelect={() => runAction(device.id, () => unblockDeviceAction(device.id))}
                                    className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 cursor-pointer outline-none"
                                  >
                                    <RotateCcw className="size-3.5" />
                                    <span>{isAr ? 'رفع الحظر وإعادة التفعيل' : 'Unblock & Approve'}</span>
                                  </DropdownMenu.Item>
                                )}

                                {device.approvalStatus !== 'REJECTED' && (
                                  <DropdownMenu.Item
                                    onSelect={() => runAction(device.id, () => rejectDeviceAction(device.id))}
                                    className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-amber-600 dark:text-amber-400 hover:bg-amber-500/10 cursor-pointer outline-none"
                                  >
                                    <ShieldAlert className="size-3.5" />
                                    <span>{isAr ? 'رفض الجهاز (Reject)' : 'Reject Device'}</span>
                                  </DropdownMenu.Item>
                                )}

                                <DropdownMenu.Separator className="my-1 h-px bg-border" />

                                <DropdownMenu.Item asChild>
                                  <Link
                                    href={`/software/deployments/new?deviceId=${device.id}`}
                                    className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs hover:bg-accent cursor-pointer outline-none"
                                  >
                                    <Package className="size-3.5 text-sky-500" />
                                    <span>{isAr ? 'نشر برنامج للجهاز' : 'Deploy Software'}</span>
                                  </Link>
                                </DropdownMenu.Item>

                                <DropdownMenu.Item asChild>
                                  <Link
                                    href={`/active-directory/domain-join`}
                                    className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs hover:bg-accent cursor-pointer outline-none"
                                  >
                                    <ShieldCheck className="size-3.5 text-indigo-500" />
                                    <span>{isAr ? 'إدارة الانضمام للدومين' : 'Domain Join'}</span>
                                  </Link>
                                </DropdownMenu.Item>

                                <DropdownMenu.Separator className="my-1 h-px bg-border" />

                                <DropdownMenu.Item
                                  onSelect={() => {
                                    const ok = window.confirm(
                                      isAr
                                        ? `هل أنت متأكد من حذف الجهاز "${device.hostname}" من السجل؟`
                                        : `Delete device "${device.hostname}" from inventory?`
                                    );
                                    if (ok) {
                                      runAction(device.id, () => deleteDeviceAction(device.id));
                                    }
                                  }}
                                  className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-destructive hover:bg-destructive/10 cursor-pointer outline-none"
                                >
                                  <Trash2 className="size-3.5" />
                                  <span>{isAr ? 'حذف الجهاز من القائمة' : 'Delete Device'}</span>
                                </DropdownMenu.Item>
                              </DropdownMenu.Content>
                            </DropdownMenu.Portal>
                          </DropdownMenu.Root>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* DataTable Footer: Page Size + Pagination */}
        <div className="border-t bg-muted/20 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
          <div className="flex items-center gap-3">
            <span>
              {isAr
                ? `عرض ${sortedDevices.length === 0 ? 0 : (safePage - 1) * pageSize + 1}–${Math.min(safePage * pageSize, sortedDevices.length)} من ${sortedDevices.length}`
                : `Showing ${sortedDevices.length === 0 ? 0 : (safePage - 1) * pageSize + 1}–${Math.min(safePage * pageSize, sortedDevices.length)} of ${sortedDevices.length}`}
            </span>
            <select
              aria-label={isAr ? 'عدد الصفوف' : 'Rows per page'}
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(1);
              }}
              className="h-7 px-2 rounded border border-input bg-background text-xs text-foreground"
            >
              <option value={10}>10 / {isAr ? 'صفحة' : 'page'}</option>
              <option value={25}>25 / {isAr ? 'صفحة' : 'page'}</option>
              <option value={50}>50 / {isAr ? 'صفحة' : 'page'}</option>
              <option value={100}>100 / {isAr ? 'صفحة' : 'page'}</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2.5 text-xs gap-1"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              <ChevronLeft className={`size-3.5 ${isAr ? 'rotate-180' : ''}`} />
              <span>{isAr ? 'السابق' : 'Prev'}</span>
            </Button>
            <span className="font-mono text-xs px-2 text-foreground">
              {safePage} / {totalPages}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2.5 text-xs gap-1"
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            >
              <span>{isAr ? 'التالي' : 'Next'}</span>
              <ChevronRight className={`size-3.5 ${isAr ? 'rotate-180' : ''}`} />
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
