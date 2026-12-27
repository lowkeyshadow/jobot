import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applySecurityHeaders,
  buildCspHeader,
  buildCspReportOnlyHeader,
  DEFAULT_REFERRER_POLICY,
  PERMISSIONS_POLICY,
  THEME_INIT_SCRIPT,
  THEME_INIT_SCRIPT_HASH,
} from "../lib/csp";
import {
  EDGE_CACHEABLE_PATHS,
  EDGE_CACHE_CONTROL,
  getEdgeCacheKeyCountForTests,
  isEdgeCacheableRequest,
  matchEdgeCache,
  putEdgeCache,
  purgeEdgeCache,
  resetEdgeCacheKeysForTests,
} from "../lib/edgeCache";

function request(url: string, init?: RequestInit): Request {
  return new Request(url, init);
}

function makeFakeCache() {
  const store = new Map<string, Response>();
  return {
    store,
    cache: {
      async match(req: RequestInfo | string) {
        return store.get(typeof req === "string" ? req : req.url);
      },
      async put(req: RequestInfo | string, response: Response) {
        store.set(typeof req === "string" ? req : req.url, response);
      },
      async delete(req: RequestInfo | string) {
        store.delete(typeof req === "string" ? req : req.url);
      },
    },
  };
}

describe("edgeCache helpers", () => {
  beforeEach(() => {
    resetEdgeCacheKeysForTests();
  });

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

  it("rejects interests=true, yes, on, and case-insensitive/trimmed variants as non-cacheable", () => {
    expect(isEdgeCacheableRequest(request("https://jobot.example/api/jobs?interests=true"))).toBe(false);
    expect(isEdgeCacheableRequest(request("https://jobot.example/api/jobs?interests=yes"))).toBe(false);
    expect(isEdgeCacheableRequest(request("https://jobot.example/api/jobs?interests=on"))).toBe(false);
    expect(isEdgeCacheableRequest(request("https://jobot.example/api/jobs?interests=%20YES"))).toBe(false);
    expect(isEdgeCacheableRequest(request("https://jobot.example/api/jobs?interests=0"))).toBe(true);
    expect(isEdgeCacheableRequest(request("https://jobot.example/api/jobs?interests=false"))).toBe(true);
  });

  it("is a no-op when caches is undefined", async () => {
    const req = request("https://jobot.example/api/jobs");
    expect(await matchEdgeCache(req)).toBeUndefined();
    await expect(
      putEdgeCache(req, new Response("ok")),
    ).resolves.toBeUndefined();
    await expect(purgeEdgeCache()).resolves.toBeUndefined();
  });

  it("stores, matches, and partially purges only matching edge cache entries", async () => {
    const { cache } = makeFakeCache();
    vi.stubGlobal("caches", { default: cache });

    const jobsReq = request("https://jobot.example/api/jobs");
    const facetsReq = request("https://jobot.example/api/facets");
    await putEdgeCache(
      jobsReq,
      new Response("{}", { headers: { "cache-control": EDGE_CACHE_CONTROL } }),
    );
    await putEdgeCache(
      facetsReq,
      new Response("[]", { headers: { "cache-control": EDGE_CACHE_CONTROL } }),
    );

    expect(await (await matchEdgeCache(jobsReq))?.text()).toBe("{}");
    expect(getEdgeCacheKeyCountForTests()).toBe(2);

    await purgeEdgeCache(["/api/jobs"]);
    expect(await matchEdgeCache(jobsReq)).toBeUndefined();
    expect(await (await matchEdgeCache(facetsReq))?.text()).toBe("[]");
    expect(getEdgeCacheKeyCountForTests()).toBe(1);

    // Purging a second time still finds the remaining key
    await purgeEdgeCache(["/api/facets"]);
    expect(await matchEdgeCache(facetsReq)).toBeUndefined();
    expect(getEdgeCacheKeyCountForTests()).toBe(0);

    expect(EDGE_CACHEABLE_PATHS).toContain("/api/jobs");
    expect(EDGE_CACHE_CONTROL).toContain("s-maxage=600");
  });

  it("caps edgeCacheKeys at 500 with FIFO eviction", async () => {
    const { cache } = makeFakeCache();
    vi.stubGlobal("caches", { default: cache });

    for (let index = 0; index < 520; index += 1) {
      await putEdgeCache(
        request(`https://jobot.example/api/jobs?page=${index}`),
        new Response("ok"),
      );
    }
    expect(getEdgeCacheKeyCountForTests()).toBe(500);

    // First 20 evicted from tracked Set, so purgeEdgeCache only deletes the last 500
    await purgeEdgeCache(["/api/jobs"]);
    expect(getEdgeCacheKeyCountForTests()).toBe(0);
    expect(
      await matchEdgeCache(request("https://jobot.example/api/jobs?page=0")),
    ).not.toBeUndefined();
    expect(
      await matchEdgeCache(request("https://jobot.example/api/jobs?page=519")),
    ).toBeUndefined();
  });
});

describe("workers/app private cache-control preservation", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("does not cache responses marked private or no-store", async () => {
    const { cache, store } = makeFakeCache();
    vi.stubGlobal("caches", { default: cache });

    let nextCacheControl = "private, no-store";
    vi.doMock("virtual:react-router/server-build", () => ({}));
    vi.doMock("react-router", () => ({
      createRequestHandler: () => async () =>
        new Response("secret", {
          status: 200,
          headers: { "cache-control": nextCacheControl },
        }),
    }));

    const workerModule = await import("../../workers/app");
    const worker = workerModule.default;
    const ctx = {
      waitUntil: (promise: Promise<unknown>) => {
        void promise;
      },
      passThroughOnException: () => {},
    } as unknown as ExecutionContext;
    const env = {} as Env;

    const privateRes = await worker.fetch(
      request(
        "https://jobot.example/api/jobs?foo=private",
      ) as unknown as Request<unknown, IncomingRequestCfProperties<unknown>>,
      env,
      ctx,
    );
    expect(privateRes.headers.get("cache-control")).toBe("private, no-store");
    expect(store.size).toBe(0);

    nextCacheControl = "no-store";
    const noStoreRes = await worker.fetch(
      request(
        "https://jobot.example/api/jobs?foo=nostore",
      ) as unknown as Request<unknown, IncomingRequestCfProperties<unknown>>,
      env,
      ctx,
    );
    expect(noStoreRes.headers.get("cache-control")).toBe("no-store");
    expect(noStoreRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(noStoreRes.headers.get("x-frame-options")).toBe("DENY");
    expect(store.size).toBe(0);
  });
});

describe("csp and security headers", () => {
  it("matches the Web Crypto SHA-256 hash of THEME_INIT_SCRIPT", async () => {
    const encoded = new TextEncoder().encode(THEME_INIT_SCRIPT);
    const digest = await crypto.subtle.digest("SHA-256", encoded);
    const bytes = new Uint8Array(digest);
    let binary = "";
    for (const byte of bytes) {
      binary += String.fromCharCode(byte);
    }
    const expectedHash = `sha256-${btoa(binary)}`;
    expect(THEME_INIT_SCRIPT_HASH).toBe(expectedHash);
    expect(buildCspReportOnlyHeader()).toContain(
      `script-src 'self' '${THEME_INIT_SCRIPT_HASH}'`,
    );
  });

  it("applies security headers and CSP on HTML responses", () => {
    const res = applySecurityHeaders(
      new Response("<!doctype html><html></html>", {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "public, s-maxage=600",
        },
      }),
    );

    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("referrer-policy")).toBe(DEFAULT_REFERRER_POLICY);
    expect(res.headers.get("permissions-policy")).toBe(PERMISSIONS_POLICY);
    expect(res.headers.get("content-security-policy")).toBe(buildCspHeader());
    expect(res.headers.get("content-security-policy-report-only")).toBe(
      buildCspReportOnlyHeader(),
    );
    expect(res.headers.get("cache-control")).toBe("public, s-maxage=600");
  });

  it("omits CSP on non-HTML responses while keeping nosniff and preserving stricter Referrer-Policy", () => {
    const res = applySecurityHeaders(
      new Response('{"ok":true}', {
        status: 200,
        headers: {
          "content-type": "application/json",
          "referrer-policy": "no-referrer",
          "cache-control": "private, no-store",
        },
      }),
    );

    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("permissions-policy")).toBe(PERMISSIONS_POLICY);
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("content-security-policy")).toBeNull();
    expect(res.headers.get("content-security-policy-report-only")).toBeNull();
  });
});
