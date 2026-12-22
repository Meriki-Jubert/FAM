export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export class LoginRateLimiter {
  private readonly buckets = new Map<string, number[]>();

  constructor(
    private readonly windowMs: number,
    private readonly maxAttempts: number,
  ) {}

  private prune(key: string, now: number): number[] {
    const cutoff = now - this.windowMs;
    const existing = this.buckets.get(key);
    if (!existing) return [];
    const active = existing.filter((ts) => ts > cutoff);
    if (active.length === 0) {
      this.buckets.delete(key);
    } else {
      this.buckets.set(key, active);
    }
    return active;
  }

  private keysFor(ip: string, username: string): string[] {
    const cleanIp = ip || 'unknown';
    const cleanUser = username.trim().toLowerCase() || 'unknown';
    return [`ip:${cleanIp}`, `pair:${cleanIp}:${cleanUser}`];
  }

  check(ip: string, username: string, now = Date.now()): RateLimitDecision {
    let blockedRetryMs = 0;
    let minRemaining = this.maxAttempts;

    for (const key of this.keysFor(ip, username)) {
      const timestamps = this.prune(key, now);
      const limit = key.startsWith('ip:') ? this.maxAttempts * 2 : this.maxAttempts;
      const remaining = Math.max(0, limit - timestamps.length);
      if (key.startsWith('pair:')) {
        minRemaining = Math.min(minRemaining, remaining);
      }
      if (timestamps.length >= limit) {
        const oldest = timestamps[0] ?? now;
        blockedRetryMs = Math.max(blockedRetryMs, oldest + this.windowMs - now);
      }
    }

    if (blockedRetryMs > 0) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.max(1, Math.ceil(blockedRetryMs / 1000)),
      };
    }

    return { allowed: true, remaining: minRemaining, retryAfterSeconds: 0 };
  }

  recordFailure(ip: string, username: string, now = Date.now()): void {
    for (const key of this.keysFor(ip, username)) {
      const timestamps = this.prune(key, now);
      timestamps.push(now);
      this.buckets.set(key, timestamps);
    }
  }

  recordSuccess(ip: string, username: string): void {
    const cleanIp = ip || 'unknown';
    const cleanUser = username.trim().toLowerCase() || 'unknown';
    this.buckets.delete(`pair:${cleanIp}:${cleanUser}`);
  }
}
