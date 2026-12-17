import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EDGE_CACHEABLE_PATHS,
  EDGE_CACHE_CONTROL,
  isEdgeCacheableRequest,
  matchEdgeCache,
  putEdgeCache,
  purgeEdgeCache,
} from "../lib/edgeCache";

function request(url: string, init?: RequestInit): Request {
  return new Request(url, init);
}

describe("edgeCache helpers", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("treats anonymous GET requests for cacheable paths as cacheable", () => {
    expect(isEdgeCacheableRequest(request("https://jobot.example/api/jobs"))).toBe(
      true,
    );
    expect(isEdgeCacheableRequest(request("https://jobot.example/"))).toBe(true);
    expect(
      isEdgeCacheableRequest(request("https://jobot.example/api/job-description")),
    ).toBe(true);
  });

  it("rejects requests with a session cookie, special params, non-GET, or unknown paths", () => {
    expect(
      isEdgeCacheableRequest(
        request("https://jobot.example/api/jobs", {
          headers: { cookie: "jobot_session=token" },
        }),
      ),
    ).toBe(false);
    expect(
      isEdgeCacheableRequest(request("https://jobot.example/api/jobs?interests=1")),
    ).toBe(false);
    expect(
      isEdgeCacheableRequest(request("https://jobot.example/api/jobs?auth_error=1")),
    ).toBe(false);
    expect(
      isEdgeCacheableRequest(request("https://jobot.example/api/jobs?account_deleted=1")),
    ).toBe(false);
    expect(
      isEdgeCacheableRequest(
        request("https://jobot.example/api/jobs", { method: "POST" }),
      ),
    ).toBe(false);
    expect(isEdgeCacheableRequest(request("https://jobot.example/profile"))).toBe(
      false,
    );
  });

  it("is a no-op when caches is undefined", async () => {
    const req = request("https://jobot.example/api/jobs");
    expect(await matchEdgeCache(req)).toBeUndefined();
    await expect(
      putEdgeCache(req, new Response("ok")),
    ).resolves.toBeUndefined();
    await expect(purgeEdgeCache()).resolves.toBeUndefined();
  });

  it("stores, matches, and purges edge cache entries", async () => {
    const store = new Map<string, Response>();
    const fakeCache = {
      async match(request: RequestInfo | string) {
        if (typeof request === "string") {
          return store.get(request);
        }
        return store.get(request.url);
      },
      async put(request: RequestInfo | string, response: Response) {
        if (typeof request === "string") {
          store.set(request, response);
        } else {
          store.set(request.url, response);
        }
      },
      async delete(request: RequestInfo | string) {
        if (typeof request === "string") {
          store.delete(request);
        } else {
          store.delete(request.url);
        }
      },
    };
    vi.stubGlobal("caches", { default: fakeCache });

    const req = request("https://jobot.example/api/jobs");
    const response = new Response("{}", {
      headers: { "cache-control": EDGE_CACHE_CONTROL },
    });
    await putEdgeCache(req, response);

    const cached = await matchEdgeCache(req);
    expect(cached).not.toBeUndefined();
    expect(await cached?.text()).toBe("{}");

    await purgeEdgeCache(["/api/jobs"]);
    expect(await matchEdgeCache(req)).toBeUndefined();

    expect(EDGE_CACHEABLE_PATHS).toContain("/api/jobs");
    expect(EDGE_CACHE_CONTROL).toContain("s-maxage=600");
  });
});
