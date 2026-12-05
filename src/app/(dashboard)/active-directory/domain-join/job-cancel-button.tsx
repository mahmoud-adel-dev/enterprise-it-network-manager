'use client';

import { useState, useTransition } from 'react';
import { Button } from '@/components/ui/button';
import { cancelDomainJoinAction, verifyManualJoinAction } from './actions';
import { Ban, Loader2 } from 'lucide-react';

export function JobCancelButton({ jobId, status }: { jobId: string; status: string }) {
  const [isPending, startTransition] = useTransition();

  const [error,setError]=useState('');
  if (status !== 'AWAITING_MANUAL_JOIN') return null;

  const handleCancel = () => {
    if (!confirm('Cancel this domain join request?')) return;
    startTransition(async () => {
      const result=await cancelDomainJoinAction(jobId);setError(result.error ?? '');
    });
  };

  return (
    <div className="space-y-2"><form className="space-y-1" onSubmit={e=>{e.preventDefault();const data=new FormData(e.currentTarget);startTransition(async()=>{const result=await verifyManualJoinAction(data);setError(result.error ?? '');});}}>
    <input type="hidden" name="jobId" value={jobId}/><input name="ticket" required maxLength={120} placeholder="Change ticket" className="border rounded px-2 w-full"/><label className="flex gap-1 text-xs"><input type="checkbox" name="secureChannelConfirmed" required/> Independent secure-channel and domain login checked</label><Button type="submit" disabled={isPending} size="sm" variant="outline">Verify manual join</Button></form>{error && <p className="text-destructive text-xs">{error}</p>}
    <Button
      variant="ghost"
      size="sm"
      className="h-7 text-xs text-muted-foreground hover:text-destructive gap-1"
      onClick={handleCancel}
      disabled={isPending}
    >
      {isPending ? <Loader2 className="size-3 animate-spin" /> : <Ban className="size-3" />}
      Cancel
    </Button></div>
  );
}
