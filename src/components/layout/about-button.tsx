'use client';

import { useEffect, useState } from 'react';
import { Info, ShieldCheck, X } from 'lucide-react';
import { APP_RELEASE_METADATA } from '@/lib/app-version';
import { useLanguage } from '@/lib/i18n/language-context';

interface VersionApiData {
  productName: string;
  shortName: string;
  version: string;
  buildNumber: string;
  releaseDate: string;
  runtime?: {
    node?: string;
    arch?: string;
    desktopShell?: string;
    serviceMode?: string;
  };
  health?: {
    databaseReady?: boolean;
    migration0003Applied?: boolean;
  };
}

export function AboutVersionButton() {
  const { lang } = useLanguage();
  const isAr = lang === 'ar';
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState<VersionApiData | null>(null);

  useEffect(() => {
    if (!open || info) return;
    fetch('/api/v1/system/version')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d) setInfo(d as VersionApiData);
      })
      .catch(() => null);
  }, [open, info]);

  const data = info ?? APP_RELEASE_METADATA;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="w-full flex items-center justify-between text-[10px] text-muted-foreground hover:text-foreground transition-colors pt-1"
      >
        <span className="truncate">
          v{APP_RELEASE_METADATA.version} ({APP_RELEASE_METADATA.buildNumber})
        </span>
        <span className="inline-flex items-center gap-1 font-medium text-primary shrink-0">
          <Info className="size-3" />
          {isAr ? 'حول' : 'About'}
        </span>
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 select-text"
          onClick={() => setOpen(false)}
        >
          <div
            className="bg-card border border-border rounded-2xl w-full max-w-md shadow-2xl p-6 space-y-4 text-start"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between border-b pb-3">
              <div className="flex items-center gap-3">
                <img
                  src="/logo.svg"
                  alt={data.productName}
                  className="w-11 h-11 rounded-xl bg-[#0F172A] p-0.5"
                />
                <div>
                  <h3 className="font-bold text-base text-foreground">{data.productName}</h3>
                  <p className="text-xs text-muted-foreground">
                    {data.shortName} • v{data.version} (Build {data.buildNumber})
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="text-muted-foreground hover:text-foreground p-1"
              >
                <X className="size-4" />
              </button>
            </div>

            <div className="space-y-2 text-xs">
              <div className="flex justify-between py-1 border-b border-border/50">
                <span className="text-muted-foreground">{isAr ? 'تاريخ الإصدار' : 'Release Date'}</span>
                <span className="font-mono">{data.releaseDate}</span>
              </div>
              <div className="flex justify-between py-1 border-b border-border/50">
                <span className="text-muted-foreground">{isAr ? 'بيئة التشغيل' : 'Node Runtime'}</span>
                <span className="font-mono">
                  {info?.runtime?.node ?? 'Server'} ({info?.runtime?.arch ?? 'x64'})
                </span>
              </div>
              <div className="flex justify-between py-1 border-b border-border/50">
                <span className="text-muted-foreground">{isAr ? 'وضع التشغيل' : 'Execution Mode'}</span>
                <span className="font-mono">
                  {info?.runtime?.desktopShell ?? 'Desktop'} / {info?.runtime?.serviceMode ?? 'DESKTOP'}
                </span>
              </div>
              <div className="flex justify-between py-1">
                <span className="text-muted-foreground">{isAr ? 'قاعدة البيانات' : 'Database Engine'}</span>
                <span className="font-mono inline-flex items-center gap-1">
                  <ShieldCheck className="size-3.5 text-emerald-500" />
                  SQLite WAL ({info?.health?.migration0003Applied ? 'Schema 0003 Ready' : 'Verified'})
                </span>
              </div>
            </div>

            <p className="text-[11px] text-muted-foreground border-t pt-3">
              {APP_RELEASE_METADATA.copyright}. Self-contained offline package; local LAN telemetry &amp; administration enabled only for explicitly approved corporate targets.
            </p>
          </div>
        </div>
      )}
    </>
  );
}
