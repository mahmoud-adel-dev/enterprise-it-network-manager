import { type NextRequest, NextResponse } from 'next/server';
import { authenticateAgent } from '@/server/auth/agent-auth';
import { validateDiagnosticPayload } from '@/lib/endpoint-diagnostics';
import {
  getPendingDiagnosticsForDevice,
  DiagnosticCorrelationError,
  recordEndpointDiagnosticResult,
} from '@/server/services/endpoint-diagnostics';

export async function GET(req: NextRequest) {
  const device = await authenticateAgent(req.headers.get('authorization'));
  if (!device) {
    return NextResponse.json(
      { code: 'AGENT_UNAUTHORIZED', message: 'Invalid agent credentials.' },
      { status: 401 },
    );
  }
  if (device.approvalStatus !== 'APPROVED' || device.managementStatus !== 'MANAGED') {
    return NextResponse.json({ pending: [] });
  }
  const pending = getPendingDiagnosticsForDevice(device.id);
  return NextResponse.json({ pending });
}

export async function POST(req: NextRequest) {
  const device = await authenticateAgent(req.headers.get('authorization'));
  if (!device) {
    return NextResponse.json(
      { code: 'AGENT_UNAUTHORIZED', message: 'Invalid agent credentials.' },
      { status: 401 },
    );
  }
  if (device.approvalStatus !== 'APPROVED' || device.managementStatus !== 'MANAGED') {
    return NextResponse.json(
      { code: 'ENDPOINT_NOT_MANAGED', message: 'Endpoint must be APPROVED and MANAGED to report diagnostics.' },
      { status: 403 },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ code: 'INVALID_REQUEST', message: 'Invalid JSON body.' }, { status: 400 });
  }

  const parsed = validateDiagnosticPayload(body);
  if (!parsed.ok) {
    return NextResponse.json({ code: 'INVALID_DIAGNOSTIC_PAYLOAD', message: parsed.error }, { status: 400 });
  }

  try {
    const saved = await recordEndpointDiagnosticResult({ deviceId: device.id, payload: parsed.value });
    return NextResponse.json({ ok: true, id: saved.id, recordedAt: saved.recordedAt });
  } catch (error) {
    if (error instanceof DiagnosticCorrelationError) {
      return NextResponse.json({ code: 'DIAGNOSTIC_CONFLICT', message: error.message }, { status: 409 });
    }
    throw error;
  }
}
