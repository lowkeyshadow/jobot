import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  consumeRouteRevalidating,
  getCachedRouteData,
  getRouteCacheVersion,
  invalidateRouteCache,
  markRouteRevalidating,
  setCachedRouteData,
} from "../lib/routeCache";

describe("routeCache", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    vi.stubGlobal("window", {});
    invalidateRouteCache();
  });

  afterEach(() => {
    invalidateRouteCache();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("is a no-op when window is undefined (SSR)", () => {
    vi.unstubAllGlobals();

    setCachedRouteData("/ssr", { ok: true });
    expect(getCachedRouteData("/ssr")).toBeNull();

    markRouteRevalidating("/ssr");
    expect(consumeRouteRevalidating("/ssr")).toBe(false);
  });

  it("stores and retrieves fresh route data", () => {
    setCachedRouteData("/?q=rust", { jobs: ["a"] });

    expect(getCachedRouteData<{ jobs: string[] }>("/?q=rust")).toEqual({
      data: { jobs: ["a"] },
      isStale: false,
    });
    expect(getCachedRouteData("/missing")).toBeNull();
  });

  it("marks entries stale after staleAfterMs and expires them after maxAgeMs", () => {
    setCachedRouteData("/profile", { user: "ada" });

    vi.advanceTimersByTime(7_999);
    expect(getCachedRouteData("/profile")).toEqual({
      data: { user: "ada" },
      isStale: false,
    });

    vi.advanceTimersByTime(1);
    expect(getCachedRouteData("/profile")).toEqual({
      data: { user: "ada" },
      isStale: true,
    });

    vi.advanceTimersByTime(52_000);
    expect(getCachedRouteData("/profile")).toBeNull();
  });

  it("respects custom maxAgeMs and staleAfterMs thresholds", () => {
    setCachedRouteData("/custom", { count: 1 });

    vi.advanceTimersByTime(500);
    expect(getCachedRouteData("/custom", 2_000, 500)).toEqual({
      data: { count: 1 },
      isStale: true,
    });

    vi.advanceTimersByTime(1_500);
    expect(getCachedRouteData("/custom", 2_000, 500)).toBeNull();
  });

  it("enforces a 20-entry LRU cap and refreshes recency on read", () => {
    for (let i = 0; i < 20; i += 1) {
      setCachedRouteData(`/route-${i}`, { index: i });
    }

    // Touch /route-0 so /route-1 becomes the least recently used entry.
    expect(getCachedRouteData("/route-0")).toEqual({
      data: { index: 0 },
      isStale: false,
    });

    setCachedRouteData("/route-20", { index: 20 });

    expect(getCachedRouteData("/route-0")).toEqual({
      data: { index: 0 },
      isStale: false,
    });
    expect(getCachedRouteData("/route-1")).toBeNull();
    expect(getCachedRouteData("/route-20")).toEqual({
      data: { index: 20 },
      isStale: false,
    });
  });

  it("prevents stale in-flight fetches from repopulating after invalidation", () => {
    const versionBefore = getRouteCacheVersion();
    setCachedRouteData("/", { page: 1 }, versionBefore);

    invalidateRouteCache();
    const versionAfter = getRouteCacheVersion();
    expect(versionAfter).toBeGreaterThan(versionBefore);
    expect(getCachedRouteData("/")).toBeNull();

    // Late write captured with pre-invalidation version is ignored.
    setCachedRouteData("/", { page: 1, stale: true }, versionBefore);
    expect(getCachedRouteData("/")).toBeNull();

    // Write captured with current version succeeds.
    setCachedRouteData("/", { page: 1, fresh: true }, versionAfter);
    expect(getCachedRouteData("/")).toEqual({
      data: { page: 1, fresh: true },
      isStale: false,
    });
  });

  it("tracks and consumes the revalidating flag once per key", () => {
    expect(consumeRouteRevalidating("/")).toBe(false);

    markRouteRevalidating("/");
    expect(consumeRouteRevalidating("/")).toBe(true);
    expect(consumeRouteRevalidating("/")).toBe(false);

    markRouteRevalidating("/profile");
    invalidateRouteCache();
    expect(consumeRouteRevalidating("/profile")).toBe(false);
  });
});
