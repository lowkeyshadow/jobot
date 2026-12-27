import { readCookie, SESSION_COOKIE } from "./google-oauth";
import { parseBooleanFlag } from "./validation";

export const EDGE_CACHE_CONTROL =
  "public, max-age=60, s-maxage=600, stale-while-revalidate=1800";
export const EDGE_CACHEABLE_PATHS = [
  "/",
  "/api/jobs",
  "/api/job-description",
  "/api/facets",
];

interface CacheLike {
  match(request: RequestInfo | string): Promise<Response | undefined>;
  put(request: RequestInfo | string, response: Response): Promise<void>;
  delete(request: RequestInfo | string): Promise<void>;
}

interface CachesLike {
  default: CacheLike;
}

const MAX_EDGE_CACHE_KEYS = 500;
const edgeCacheKeys = new Set<string>();

function getEdgeCache(): CacheLike | undefined {
  if (typeof caches === "undefined" || caches === null) {
    return undefined;
  }
  const cache = (caches as unknown as CachesLike).default;
  return cache ?? undefined;
}

export function isEdgeCacheableRequest(request: Request): boolean {
  if (request.method !== "GET") {
    return false;
  }
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return false;
  }
  if (!EDGE_CACHEABLE_PATHS.includes(url.pathname)) {
    return false;
  }
  if (url.pathname !== "/api/facets" && readCookie(request, SESSION_COOKIE) !== null) {
    return false;
  }
  const params = url.searchParams;
  if (
    parseBooleanFlag(params.get("interests")) ||
    params.get("auth_error") ||
    params.get("account_deleted")
  ) {
    return false;
  }
  return true;
}

export async function matchEdgeCache(
  request: Request,
): Promise<Response | undefined> {
  const cache = getEdgeCache();
  if (!cache) {
    return undefined;
  }
  return cache.match(request);
}

export async function putEdgeCache(
  request: Request,
  response: Response,
): Promise<void> {
  const cache = getEdgeCache();
  if (!cache) {
    return;
  }
  await cache.put(request, response);
  edgeCacheKeys.delete(request.url);
  edgeCacheKeys.add(request.url);
  while (edgeCacheKeys.size > MAX_EDGE_CACHE_KEYS) {
    const oldest = edgeCacheKeys.values().next().value;
    if (oldest === undefined) {
      break;
    }
    edgeCacheKeys.delete(oldest);
  }
}

export async function purgeEdgeCache(
  paths: readonly string[] = EDGE_CACHEABLE_PATHS,
): Promise<void> {
  const cache = getEdgeCache();
  if (!cache) {
    return;
  }
  const toDelete: string[] = [];
  for (const url of edgeCacheKeys) {
    if (!paths.includes(new URL(url).pathname)) {
      continue;
    }
    toDelete.push(url);
  }
  for (const url of toDelete) {
    await cache.delete(new Request(url));
    edgeCacheKeys.delete(url);
  }
}

export function getEdgeCacheKeyCountForTests(): number {
  return edgeCacheKeys.size;
}

export function resetEdgeCacheKeysForTests(): void {
  edgeCacheKeys.clear();
}
