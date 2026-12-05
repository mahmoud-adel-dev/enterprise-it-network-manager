/**
 * Explicit background job and deployment target state machine.
 * Prevents invalid transitions and ensures uncertain remote execution is never marked SUCCESS.
 */
export const JOB_STATES = [
  'QUEUED',
  'APPROVED',
  'RUNNING',
  'AWAITING_VERIFICATION',
  'SUCCESS',
  'FAILED',
  'CANCELLED',
  'EXPIRED',
  'DEAD_LETTER',
] as const;

export type JobState = (typeof JOB_STATES)[number];

const ALLOWED_TRANSITIONS: Record<JobState, ReadonlySet<JobState>> = {
  QUEUED: new Set(['APPROVED', 'RUNNING', 'CANCELLED', 'EXPIRED']),
  APPROVED: new Set(['RUNNING', 'CANCELLED', 'EXPIRED']),
  RUNNING: new Set(['AWAITING_VERIFICATION', 'SUCCESS', 'FAILED', 'CANCELLED', 'EXPIRED', 'DEAD_LETTER']),
  AWAITING_VERIFICATION: new Set(['SUCCESS', 'FAILED', 'CANCELLED', 'EXPIRED']),
  SUCCESS: new Set([]),
  FAILED: new Set(['QUEUED']), // explicit manual re-queue only
  CANCELLED: new Set([]),
  EXPIRED: new Set(['QUEUED', 'DEAD_LETTER', 'FAILED']),
  DEAD_LETTER: new Set([]),
};

export function canTransitionJobState(from: JobState, to: JobState): boolean {
  return ALLOWED_TRANSITIONS[from]?.has(to) ?? false;
}

export function isTerminalJobState(state: JobState): boolean {
  return state === 'SUCCESS' || state === 'CANCELLED' || state === 'DEAD_LETTER';
}

export function mapDeploymentTargetToJobState(targetStatus: string): JobState {
  switch (targetStatus) {
    case 'QUEUED':
    case 'RETRY_PENDING':
      return 'QUEUED';
    case 'DOWNLOADING':
    case 'VERIFYING_PACKAGE':
    case 'INSTALLING':
      return 'RUNNING';
    case 'VERIFYING_INSTALLATION':
      return 'AWAITING_VERIFICATION';
    case 'SUCCESS':
      return 'SUCCESS';
    case 'FAILED':
      return 'FAILED';
    case 'CANCELLED':
      return 'CANCELLED';
    case 'EXPIRED':
      return 'EXPIRED';
    case 'DEAD_LETTER':
      return 'DEAD_LETTER';
    default:
      return 'FAILED';
  }
}

export function canTransitionDeploymentTarget(fromStatus: string, toStatus: string): boolean {
  const from = mapDeploymentTargetToJobState(fromStatus);
  const to = mapDeploymentTargetToJobState(toStatus);
  if (from === to && (from === 'RUNNING' || from === 'AWAITING_VERIFICATION')) {
    return true;
  }
  return canTransitionJobState(from, to);
}

export function computeBackoffMs(
  attempt: number,
  baseMs = 5_000,
  maxMs = 300_000,
): number {
  const safeAttempt = Math.max(1, Math.floor(attempt));
  const raw = baseMs * 2 ** (safeAttempt - 1);
  return Math.min(raw, maxMs);
}

/**
 * Deterministic-or-random polling jitter to prevent thundering herd bursts at 500+ endpoints.
 */
export function computeNextPollDelaySeconds(
  baseIntervalSeconds = 60,
  jitterFraction = 0.2,
  randomSample = Math.random(),
): number {
  const base = Math.max(15, Math.min(3600, Math.round(baseIntervalSeconds)));
  const clampedFraction = Math.max(0, Math.min(0.5, jitterFraction));
  const clampedSample = Math.max(0, Math.min(1, randomSample));
  const spread = base * clampedFraction;
  return Math.max(10, Math.round(base + (clampedSample * 2 - 1) * spread));
}

export function evaluateLeaseExpiration(params: {
  status: JobState;
  attempts: number;
  maxAttempts: number;
  leaseExpiresAt: Date | null;
  now?: number;
}): { expired: boolean; nextStatus: JobState; reason?: string } {
  const now = params.now ?? Date.now();
  if (params.status !== 'RUNNING' && params.status !== 'AWAITING_VERIFICATION') {
    return { expired: false, nextStatus: params.status };
  }
  if (params.leaseExpiresAt && params.leaseExpiresAt.getTime() > now) {
    return { expired: false, nextStatus: params.status };
  }

  if (params.attempts >= params.maxAttempts) {
    return {
      expired: true,
      nextStatus: 'DEAD_LETTER',
      reason: 'Lease expired after reaching maximum retry attempts.',
    };
  }

  return {
    expired: true,
    nextStatus: 'EXPIRED',
    reason: 'Lease expired before execution verification completed.',
  };
}

/** Renewal never shortens an existing valid lease. */
export function computeRenewedLeaseExpiry(current: Date, now: Date, extensionMinutes: number): Date {
  if (!Number.isFinite(current.getTime()) || current.getTime() <= now.getTime()) throw new Error('Lease expired.');
  if (!Number.isFinite(extensionMinutes) || extensionMinutes <= 0) throw new Error('Invalid lease extension.');
  return new Date(Math.max(current.getTime(), now.getTime() + extensionMinutes * 60_000));
}
