import { type NextRequest, NextResponse } from 'next/server';
import { authenticateAgent } from '@/server/auth/agent-auth';

/** One-phase rotation could strand a remote device if the response or DPAPI save fails. */
export async function POST(req: NextRequest) {
  const device = await authenticateAgent(req.headers.get('authorization'));
  if (!device) return NextResponse.json({ code: 'AGENT_UNAUTHORIZED' }, { status: 401 });
  if (device.approvalStatus !== 'APPROVED' || device.managementStatus !== 'MANAGED') {
    return NextResponse.json({ code: 'ENDPOINT_NOT_MANAGED' }, { status: 403 });
  }
  return NextResponse.json({ code: 'ROTATION_RECOVERY_UNVALIDATED', message: 'Automatic credential rotation is unavailable until durable client acknowledgement and recovery have been validated. Existing credential unchanged.' }, { status: 503 });
}
