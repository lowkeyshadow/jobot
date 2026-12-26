const MAX_RATE_LIMIT_BUCKETS = 10_000;

interface RateLimitBucket {
  count: number;
  resetTime: number;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetTime: number;
  retryAfterSeconds: number;
}

const buckets = new Map<string, RateLimitBucket>();

// Deleting keys from a JS Map during iteration is spec-safe; also handle
// non-finite timestamps defensively so expired entries can always be reclaimed.
function pruneExpired(now: number): void {
  for (const [key, bucket] of buckets) {
    if (!Number.isFinite(bucket.resetTime) || bucket.resetTime <= now) {
      buckets.delete(key);
    }
  }
}

function evictOldest(): boolean {
  const oldest = buckets.keys().next();
  if (oldest.done) {
    return false;
  }
  return buckets.delete(oldest.value);
}

/**
 * Fixed-window, isolate-local rate limiter bounded by MAX_RATE_LIMIT_BUCKETS.
 * Expired entries are pruned lazily before evicting oldest keys.
 */
export function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number,
  now: number = Date.now(),
): RateLimitResult {
  const safeNow = Number.isFinite(now) ? now : Date.now();
  const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 1;
  const safeWindow = Number.isFinite(windowMs)
    ? Math.max(1, Math.floor(windowMs))
    : 1;

  let bucket = buckets.get(key);
  if (!bucket || !Number.isFinite(bucket.resetTime) || bucket.resetTime <= safeNow) {
    if (buckets.size >= MAX_RATE_LIMIT_BUCKETS) {
      pruneExpired(safeNow);
      while (buckets.size >= MAX_RATE_LIMIT_BUCKETS && evictOldest()) {
        // Keep map bounded even when all entries remain active.
      }
    }
    buckets.delete(key);
    bucket = { count: 0, resetTime: safeNow + safeWindow };
    buckets.set(key, bucket);
  }

  if (bucket.count >= safeLimit) {
    return {
      allowed: false,
      limit: safeLimit,
      remaining: 0,
      resetTime: bucket.resetTime,
      retryAfterSeconds: Math.max(
        1,
        Math.ceil((bucket.resetTime - safeNow) / 1000),
      ),
    };
  }

  bucket.count += 1;
  return {
    allowed: true,
    limit: safeLimit,
    remaining: Math.max(0, safeLimit - bucket.count),
    resetTime: bucket.resetTime,
    retryAfterSeconds: 0,
  };
}

export function extractClientIp(request: Request): string {
  const cfConnectingIp = request.headers.get("cf-connecting-ip");
  if (cfConnectingIp && cfConnectingIp.trim()) {
    return cfConnectingIp.trim().slice(0, 128);
  }

  const forwardedFor = request.headers.get("x-forwarded-for");
  if (forwardedFor) {
    const first = forwardedFor.split(",")[0]?.trim();
    if (first) {
      return first.slice(0, 128);
    }
  }

  const realIp = request.headers.get("x-real-ip");
  if (realIp && realIp.trim()) {
    return realIp.trim().slice(0, 128);
  }

  return "unknown";
}

export function resetRateLimiterForTests(): void {
  buckets.clear();
}

export function getRateLimiterBucketCountForTests(): number {
  return buckets.size;
}
