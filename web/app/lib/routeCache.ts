const MAX_CACHE_ENTRIES = 20;
const DEFAULT_MAX_AGE_MS = 60_000;
const DEFAULT_STALE_AFTER_MS = 8_000;

interface CacheEntry {
  data: unknown;
  cachedAt: number;
}

const cache = new Map<string, CacheEntry>();
const revalidatingKeys = new Set<string>();
let cacheVersion = 0;

function isBrowser(): boolean {
  return typeof window !== "undefined";
}

export function getCachedRouteData<T>(
  key: string,
  maxAgeMs = DEFAULT_MAX_AGE_MS,
  staleAfterMs = DEFAULT_STALE_AFTER_MS,
): { data: T; isStale: boolean } | null {
  if (!isBrowser()) {
    return null;
  }

  const entry = cache.get(key);
  if (!entry) {
    return null;
  }

  const ageMs = Date.now() - entry.cachedAt;
  if (maxAgeMs <= 0 || ageMs >= maxAgeMs || ageMs < 0) {
    cache.delete(key);
    return null;
  }

  // Refresh LRU order on read.
  cache.delete(key);
  cache.set(key, entry);

  return {
    data: entry.data as T,
    isStale: ageMs >= staleAfterMs,
  };
}

export function setCachedRouteData(
  key: string,
  data: unknown,
  expectedVersion?: number,
): void {
  if (!isBrowser()) {
    return;
  }

  if (expectedVersion !== undefined && expectedVersion !== cacheVersion) {
    return;
  }

  if (cache.has(key)) {
    cache.delete(key);
  } else {
    while (cache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      cache.delete(oldestKey);
    }
  }

  cache.set(key, {
    data,
    cachedAt: Date.now(),
  });
}

export function getRouteCacheVersion(): number {
  return cacheVersion;
}

export function invalidateRouteCache(): void {
  cacheVersion += 1;
  cache.clear();
  revalidatingKeys.clear();
}

export function markRouteRevalidating(key: string): void {
  if (!isBrowser()) {
    return;
  }
  revalidatingKeys.add(key);
}

export function consumeRouteRevalidating(key: string): boolean {
  if (!isBrowser()) {
    return false;
  }
  const had = revalidatingKeys.has(key);
  if (had) {
    revalidatingKeys.delete(key);
  }
  return had;
}
