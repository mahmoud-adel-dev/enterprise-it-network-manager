'use client';

import { useState, useTransition } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { verifyManualJoinAction } from './actions';
import { ShieldCheck, X } from 'lucide-react';

export function VerifyJoinButton({ jobId, hostname }: { jobId: string; hostname: string }) {
  const [open, setOpen] = useState(false);
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    const fd = new FormData(e.currentTarget);
    startTransition(async () => {
      const res = await verifyManualJoinAction(fd);
      if (res.success) {
        setOpen(false);
      } else {
        setError(res.error || 'Verification failed.');
      }
    });
  };

  return (
    <>
      <Button size="sm" variant="outline" className="h-7 px-2 text-xs gap-1" onClick={() => setOpen(true)}>
        <ShieldCheck className="size-3.5 text-emerald-500" />
        Verify
      </Button>
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="bg-card border border-border rounded-xl w-full max-w-md shadow-xl p-5 space-y-4 text-left">
            <div className="flex items-center justify-between border-b pb-2">
              <h4 className="font-semibold text-sm">Verify Domain Join — {hostname}</h4>
              <button onClick={() => setOpen(false)} className="text-muted-foreground hover:text-foreground">
                <X className="size-4" />
              </button>
            </div>
            {error && <div className="p-2.5 text-xs rounded bg-destructive/10 text-destructive border border-destructive/20">{error}</div>}
            <form onSubmit={onSubmit} className="space-y-3 text-xs">
              <input type="hidden" name="jobId" value={jobId} />
              <div>
                <label className="font-medium block mb-1">Approved Change Ticket *</label>
                <Input name="ticket" required placeholder="CHG-2026-0412" className="h-8 text-xs font-mono" />
              </div>
              <label className="flex items-start gap-2">
                <input type="checkbox" name="secureChannelConfirmed" required />
                <span>I independently verified <code className="font-mono">Test-ComputerSecureChannel</code> = True and confirmed post-restart domain logon &amp; single enabled AD object in pilot OU (different operator from requester).</span>
              </label>
              <div className="flex justify-end gap-2 pt-2 border-t">
                <Button type="button" variant="outline" size="sm" onClick={() => setOpen(false)} disabled={isPending}>
                  Close
                </Button>
                <Button type="submit" size="sm" disabled={isPending}>
                  {isPending ? 'Verifying...' : 'Confirm Verification'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
