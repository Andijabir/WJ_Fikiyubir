import type { NextRequest } from 'next/server';

const globalForRateLimit = globalThis as unknown as {
  __wjfRateLimits?: Map<string, number[]>;
};

function getBuckets(): Map<string, number[]> {
  if (!globalForRateLimit.__wjfRateLimits) {
    globalForRateLimit.__wjfRateLimits = new Map();
  }
  return globalForRateLimit.__wjfRateLimits;
}

export function getClientIp(req: NextRequest): string {
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  const realIp = req.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;
  return 'local';
}

export function peekRateLimit(
  bucketKey: string,
  maxRequests: number,
  windowMs: number
): { allowed: boolean; remaining: number; retryAfterSec: number } {
  const now = Date.now();
  const cutoff = now - windowMs;
  const buckets = getBuckets();
  const existing = buckets.get(bucketKey) ?? [];
  const active = existing.filter((ts) => ts > cutoff);
  if (active.length !== existing.length) {
    if (active.length === 0) buckets.delete(bucketKey);
    else buckets.set(bucketKey, active);
  }

  if (active.length >= maxRequests) {
    const oldest = active[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    return { allowed: false, remaining: 0, retryAfterSec };
  }

  return {
    allowed: true,
    remaining: Math.max(0, maxRequests - active.length),
    retryAfterSec: 0,
  };
}

export function clearRateLimit(bucketKey: string): void {
  getBuckets().delete(bucketKey);
}

export function clearAllRateLimits(): void {
  getBuckets().clear();
}

export function checkRateLimit(
  bucketKey: string,
  maxRequests: number,
  windowMs: number
): { allowed: boolean; remaining: number; retryAfterSec: number } {
  const now = Date.now();
  const cutoff = now - windowMs;
  const buckets = getBuckets();

  // Bound map size if many transient keys accumulate
  if (buckets.size > 5000) {
    for (const [key, stamps] of buckets.entries()) {
      const fresh = stamps.filter((ts) => ts > cutoff);
      if (fresh.length === 0) {
        buckets.delete(key);
      } else {
        buckets.set(key, fresh);
      }
    }
  }

  const existing = buckets.get(bucketKey) ?? [];
  const active = existing.filter((ts) => ts > cutoff);

  if (active.length >= maxRequests) {
    const oldest = active[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    buckets.set(bucketKey, active);
    return { allowed: false, remaining: 0, retryAfterSec };
  }

  active.push(now);
  buckets.set(bucketKey, active);
  return {
    allowed: true,
    remaining: Math.max(0, maxRequests - active.length),
    retryAfterSec: 0,
  };
}
