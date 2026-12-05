'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { triggerScanAction } from '../actions';
import { Radio, Loader2, AlertCircle, ArrowLeft, Sparkles, Wifi, CheckCircle2 } from 'lucide-react';
import Link from 'next/link';
import type { DetectedLanSubnet } from '@/server/services/local-subnets';

interface VlanOption {
  id: string;
  vlanNumber: number;
  name: string;
  subnet: string | null;
}

interface ScanFormProps {
  vlans: VlanOption[];
  detectedSubnets: DetectedLanSubnet[];
  discoveryEnabled: boolean;
  allowedCidrsMode: string;
}

export function ScanForm({
  vlans,
  detectedSubnets,
  discoveryEnabled,
  allowedCidrsMode,
}: ScanFormProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const primarySubnet = detectedSubnets[0];
  const [cidr, setCidr] = useState<string>(primarySubnet?.cidr ?? '');
  const [scopeName, setScopeName] = useState<string>(
    primarySubnet
      ? `Auto-Discovery (${primarySubnet.interfaceName} — ${primarySubnet.cidr})`
      : 'Corporate Subnet Discovery'
  );

  const handleSelectDetected = (subnet: DetectedLanSubnet) => {
    setCidr(subnet.cidr);
    setScopeName(`Auto-Discovery (${subnet.interfaceName} — ${subnet.cidr})`);
    setError(null);
  };

  const handleAutoLaunch = () => {
    setError(null);
    const formData = new FormData();
    formData.set('mode', 'auto');
    if (primarySubnet) {
      formData.set('cidr', primarySubnet.cidr);
      formData.set('name', `Auto-Discovery (${primarySubnet.interfaceName} — ${primarySubnet.cidr})`);
    }
    startTransition(async () => {
      const res = await triggerScanAction(formData);
      if (res.success) {
        router.push('/network/discovery');
      } else {
        setError(res.error || 'Failed to start automatic scan.');
      }
    });
  };

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);

    const formData = new FormData(e.currentTarget);
    startTransition(async () => {
      const res = await triggerScanAction(formData);
      if (res.success) {
        router.push('/network/discovery');
      } else {
        setError(res.error || 'Failed to start scan.');
      }
    });
  };

  return (
    <div className="space-y-4">
      {/* Auto-Detected Local Networks Card */}
      <div className="border border-primary/25 rounded-xl p-5 bg-primary/5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-primary/15 text-primary">
              <Wifi className="size-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-foreground">
                Automatic Network Detection
              </h2>
              <p className="text-xs text-muted-foreground">
                {detectedSubnets.length > 0
                  ? 'Select a detected local LAN interface below or launch an automatic scan immediately.'
                  : 'No active private IPv4 LAN interface was detected automatically.'}
              </p>
            </div>
          </div>

          {primarySubnet && (
            <Button
              type="button"
              size="sm"
              onClick={handleAutoLaunch}
              disabled={isPending || !discoveryEnabled}
              className="gap-1.5"
            >
              {isPending ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Sparkles className="size-3.5" />
              )}
              Auto-Scan Now ({primarySubnet.cidr})
            </Button>
          )}
        </div>

        {detectedSubnets.length > 0 && (
          <div className="flex flex-wrap gap-2 pt-1">
            {detectedSubnets.map((subnet) => {
              const selected = cidr.trim() === subnet.cidr;
              return (
                <button
                  key={subnet.cidr}
                  type="button"
                  onClick={() => handleSelectDetected(subnet)}
                  className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-mono transition-all ${
                    selected
                      ? 'border-primary bg-primary/15 text-foreground shadow-xs'
                      : 'border-border bg-card hover:border-primary/40 text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {selected ? (
                    <CheckCircle2 className="size-3.5 text-primary" />
                  ) : (
                    <span className="size-2 rounded-full bg-emerald-500" />
                  )}
                  <span className="font-semibold">{subnet.interfaceName}</span>
                  <Badge variant="secondary" className="font-mono text-[11px]">
                    {subnet.cidr}
                  </Badge>
                  <span className="text-[11px] opacity-75">Host: {subnet.ipAddress}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Manual / Customizable Scan Form */}
      <form onSubmit={handleSubmit} className="border border-border rounded-xl p-6 bg-card space-y-4">
        {!discoveryEnabled && (
          <div className="p-3.5 bg-amber-500/10 border border-amber-500/25 rounded-lg text-sm text-amber-600 dark:text-amber-400 flex items-center gap-2">
            <AlertCircle className="size-4 shrink-0" />
            <span>
              Network discovery is disabled (<code className="font-mono">DISCOVERY_ENABLED=false</code>). Enable it in <code className="font-mono">.env.local</code> and restart the server.
            </span>
          </div>
        )}

        {error && (
          <div className="p-3.5 bg-destructive/10 border border-destructive/20 rounded-lg text-sm text-destructive flex items-center gap-2">
            <AlertCircle className="size-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div>
          <Label htmlFor="name">Scan Scope Name *</Label>
          <Input
            id="name"
            name="name"
            required
            placeholder="e.g. Office LAN - Floor 1"
            value={scopeName}
            onChange={(e) => setScopeName(e.target.value)}
            className="mt-1"
          />
        </div>

        <div>
          <Label htmlFor="cidr">Target Subnet / CIDR Range *</Label>
          <Input
            id="cidr"
            name="cidr"
            required
            placeholder="192.168.1.0/24"
            value={cidr}
            onChange={(e) => setCidr(e.target.value)}
            className="mt-1 font-mono text-sm"
          />
          <p className="text-xs text-muted-foreground mt-1">
            Auto-populated from local interface or enter any approved private IPv4 subnet (/24 to /32). Server allowlist mode: <code className="font-mono">{allowedCidrsMode}</code>.
          </p>
        </div>

        <div>
          <Label htmlFor="vlanId">Associated VLAN (Optional)</Label>
          <select
            id="vlanId"
            name="vlanId"
            className="mt-1 w-full h-9 rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-xs focus:outline-hidden focus:ring-1 focus:ring-ring"
          >
            <option value="" className="bg-popover text-popover-foreground">None / Auto-detect</option>
            {vlans.map((v) => (
              <option key={v.id} value={v.id} className="bg-popover text-popover-foreground">
                VLAN {v.vlanNumber} — {v.name} {v.subnet ? `(${v.subnet})` : ''}
              </option>
            ))}
          </select>
        </div>

        <div className="flex justify-between items-center pt-3 border-t border-border">
          <Button variant="outline" asChild>
            <Link href="/network/discovery">
              <ArrowLeft className="size-4 mr-1.5" /> Cancel
            </Link>
          </Button>

          <Button type="submit" disabled={isPending || !discoveryEnabled} className="gap-2">
            {isPending ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                Initializing Scan...
              </>
            ) : (
              <>
                <Radio className="size-4" />
                Launch Network Scan
              </>
            )}
          </Button>
        </div>
      </form>
    </div>
  );
}
