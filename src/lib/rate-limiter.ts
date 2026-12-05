/**
 * Bounded in-memory sliding-window rate limiter for auth and enrollment endpoints.
 * Caps tracked keys to prevent unbounded memory growth.
 */
interface BucketEntry {
  timestamps: number[];
}

export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, BucketEntry>();
  private readonly maxKeys: number;

  constructor(maxKeys = 5000) {
    this.maxKeys = maxKeys;
  }

  check(
    key: string,
    limit: number,
    windowMs: number,
    now = Date.now(),
  ): { allowed: boolean; remaining: number; retryAfterMs: number } {
    const normalizedKey = key.trim() || 'unknown';
    const cutoff = now - windowMs;

    const existing = this.buckets.get(normalizedKey);
    const active = existing ? existing.timestamps.filter((t) => t > cutoff) : [];

    if (active.length >= limit) {
      const oldest = active[0] ?? now;
      const retryAfterMs = Math.max(0, oldest + windowMs - now);
      this.buckets.set(normalizedKey, { timestamps: active });
      return { allowed: false, remaining: 0, retryAfterMs };
    }

    active.push(now);

    if (this.buckets.size >= this.maxKeys && !this.buckets.has(normalizedKey)) {
      const firstKey = this.buckets.keys().next().value;
      if (firstKey !== undefined) this.buckets.delete(firstKey);
    }

    this.buckets.set(normalizedKey, { timestamps: active });
    return {
      allowed: true,
      remaining: Math.max(0, limit - active.length),
      retryAfterMs: 0,
    };
  }

  reset(key?: string): void {
    if (key === undefined) {
      this.buckets.clear();
    } else {
      this.buckets.delete(key);
    }
  }
}

export const loginRateLimiter = new SlidingWindowRateLimiter(5000);
export const enrollRateLimiter = new SlidingWindowRateLimiter(5000);
