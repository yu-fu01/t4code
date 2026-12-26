// oxlint-disable effecttsgo/global-date -- Self-hosted relay/auth module runs directly on standard Node/Web APIs outside Effect runtime.
export class SlidingWindowRateLimiter {
  private readonly hits = new Map<string, Array<number>>();
  private readonly maxAttempts: number;
  private readonly windowMs: number;

  constructor(options: { readonly maxAttempts: number; readonly windowMs: number }) {
    this.maxAttempts = options.maxAttempts;
    this.windowMs = options.windowMs;
  }

  check(
    key: string,
    now = Date.now(),
  ): { readonly allowed: boolean; readonly retryAfterSeconds: number } {
    const cutoff = now - this.windowMs;
    const entries = (this.hits.get(key) ?? []).filter((ts) => ts > cutoff);
    if (entries.length >= this.maxAttempts) {
      const oldest = entries[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      this.hits.set(key, entries);
      return { allowed: false, retryAfterSeconds };
    }
    this.hits.set(key, entries);
    return { allowed: true, retryAfterSeconds: 0 };
  }

  recordFailure(key: string, now = Date.now()): void {
    const cutoff = now - this.windowMs;
    const entries = (this.hits.get(key) ?? []).filter((ts) => ts > cutoff);
    entries.push(now);
    this.hits.set(key, entries);
  }

  reset(key: string): void {
    this.hits.delete(key);
  }
}
