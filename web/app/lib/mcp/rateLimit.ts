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

function pruneExpired(now: number): void {
  for (const [key, bucket] of buckets) {
    if (bucket.resetTime <= now) {
      buckets.delete(key);
    }
  }
}

function evictOldest(): void {
  const oldest = buckets.keys().next();
  if (!oldest.done) {
    buckets.delete(oldest.value);
  }
}

export function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number,
  now: number = Date.now(),
): RateLimitResult {
  const safeLimit = Math.max(1, Math.floor(limit));
  const safeWindow = Math.max(1, Math.floor(windowMs));

  let bucket = buckets.get(key);
  if (!bucket || bucket.resetTime <= now) {
    if (buckets.size >= MAX_RATE_LIMIT_BUCKETS) {
      pruneExpired(now);
      while (buckets.size >= MAX_RATE_LIMIT_BUCKETS) {
        evictOldest();
      }
    }
    buckets.delete(key);
    bucket = { count: 0, resetTime: now + safeWindow };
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
        Math.ceil((bucket.resetTime - now) / 1000),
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
