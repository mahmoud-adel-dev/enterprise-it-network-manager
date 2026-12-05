'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { autoDiscoverLocalNetworkAction } from './actions';
import { Sparkles, Loader2, AlertCircle } from 'lucide-react';
import type { DetectedLanSubnet } from '@/server/services/local-subnets';

interface AutoScanButtonProps {
  detectedSubnets: DetectedLanSubnet[];
  discoveryEnabled: boolean;
}

export function AutoScanButton({ detectedSubnets, discoveryEnabled }: AutoScanButtonProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const primary = detectedSubnets[0];

  const handleAutoScan = () => {
    setError(null);
    startTransition(async () => {
      const res = await autoDiscoverLocalNetworkAction(primary?.cidr);
      if (res.success) {
        router.refresh();
      } else {
        setError(res.error || 'Failed to launch automatic discovery.');
      }
    });
  };

  return (
    <div className="flex flex-col items-end gap-1.5">
      <Button
        type="button"
        onClick={handleAutoScan}
        disabled={isPending || !discoveryEnabled || detectedSubnets.length === 0}
        className="gap-2"
        title={
          primary
            ? `Auto-scan ${primary.interfaceName} (${primary.cidr})`
            : 'No private IPv4 LAN interface detected'
        }
      >
        {isPending ? (
          <>
            <Loader2 className="size-4 animate-spin" />
            Scanning Local LAN...
          </>
        ) : (
          <>
            <Sparkles className="size-4" />
            {primary ? `Auto-Scan (${primary.cidr})` : 'Auto-Detect & Scan'}
          </>
        )}
      </Button>
      {error && (
        <span className="text-xs text-destructive flex items-center gap-1">
          <AlertCircle className="size-3.5 shrink-0" />
          {error}
        </span>
      )}
    </div>
  );
}
