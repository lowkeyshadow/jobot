import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "../db/queries";
import { jobs } from "../db/schema";
import { computeCodeChallenge, randomToken } from "../lib/google-oauth";
import {
  API_KEY_PREFIX,
  authenticateMcpRequest,
  constantTimeHexEqual,
  createUserApiKey,
  listUserApiKeys,
  revokeUserApiKey,
  withMcpOAuthChallenge,
  type McpAuth,
} from "../lib/mcp/auth";
import { handleMcpOrOAuthRequest } from "../lib/mcp/handler";
import {
  approvePendingOAuthRequest,
  createPendingOAuthRequest,
  denyPendingOAuthRequest,
  exchangeOAuthToken,
  getAuthorizationServerMetadata,
  getPendingOAuthRequestInfo,
  getProtectedResourceMetadata,
  listUserOAuthConnections,
  registerOAuthClient,
  revokeUserOAuthConnection,
} from "../lib/mcp/oauth";
import {
  checkRateLimit,
  extractClientIp,
  getRateLimiterBucketCountForTests,
  resetRateLimiterForTests,
} from "../lib/mcp/rateLimit";
import {
  executeToolCall,
  getMcpPrompt,
  MCP_PROMPTS,
  MCP_TOOLS,
} from "../lib/mcp/tools";
import {
  hasScope,
  MCP_SCOPES,
  McpError,
  parseScopes,
  validateCodeChallenge,
  validateJobId,
  validateRadarId,
  validateRedirectUri,
} from "../lib/mcp/validation";
import {
  setUserJobState,
  upsertGoogleUserAndCreateSession,
} from "../lib/session";
import { createD1Mock, type D1Mock } from "./d1Mock";

function makeEnv(mock: D1Mock): Env {
  return { DB: mock.d1 } as unknown as Env;
}

function makeContext() {
  const waiting: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => {
      waiting.push(promise);
    },
    passThroughOnException: () => {},
    props: {},
  } as unknown as ExecutionContext;
  return { ctx, waiting };
}

async function createUser(env: Env, label = "mcp") {
  const email = `${label}-${crypto.randomUUID()}@example.com`;
  return upsertGoogleUserAndCreateSession(
    env,
    {
      sub: `sub-${email}`,
      email,
      emailVerified: true,
      name: "MCP Tester",
      avatarUrl: "",
    },
    { now: new Date("2026-01-01T00:00:00.000Z") },
  );
}

async function insertJob(
  env: Env,
  overrides: Partial<typeof jobs.$inferInsert> & { id: string },
): Promise<string> {
  const now = new Date().toISOString();
  const tags = ["typescript"];
  await getDb(env.DB).insert(jobs).values({
    contentHash: `hash-${overrides.id}`,
    source: "greenhouse",
    externalId: "",
    company: "Acme",
    companySlug: "acme",
    title: "Backend Engineer",
    location: "Remote",
    workMode: "remote",
    region: "global",
    roleCategory: "backend",
    experienceLevel: "mid",
    tagsJson: JSON.stringify(tags),
    tagsText: tags.join(" "),
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    applyUrl: "https://example.com/apply",
    sourceUrl: "",
    descriptionSnippet: "Build reliable services",
    descriptionHtml: "<p>Build reliable services</p>",
    postedAt: now,
    firstSeenAt: now,
    lastSeenAt: now,
    isActive: true,
    ...overrides,
  });
  return overrides.id;
}

function mcpRequest(
  path: string,
  token?: string,
  init: RequestInit = {},
): Request {
  const headers = new Headers(init.headers);
  if (token) {
    headers.set("authorization", `Bearer ${token}`);
  }
  headers.set("accept", headers.get("accept") ?? "application/json");
  return new Request(`https://jobot.example${path}`, { ...init, headers });
}

async function authenticate(
  env: Env,
  token: string,
  path = "/mcp",
): Promise<McpAuth> {
  const auth = await authenticateMcpRequest(
    mcpRequest(path, token),
    env,
    undefined,
  );
  expect(auth).not.toBeNull();
  return auth as McpAuth;
}

async function postMcp(
  env: Env,
  ctx: ExecutionContext,
  token: string,
  payload: unknown,
  accept = "application/json",
): Promise<Response> {
  const response = await handleMcpOrOAuthRequest(
    new Request("https://jobot.example/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept,
      },
      body: JSON.stringify(payload),
    }),
    env,
    ctx,
  );
  expect(response).not.toBeNull();
  return response as Response;
}

async function registerClient(env: Env) {
  return registerOAuthClient(env, {
    client_name: "Test Client",
    redirect_uris: ["https://client.example/callback"],
    token_endpoint_auth_method: "none",
  });
}

async function authorizeForUser(
  env: Env,
  clientId: string,
  userId: string,
  verifier: string,
  now = Date.now(),
) {
  const challenge = await computeCodeChallenge(verifier);
  const url = new URL("https://jobot.example/oauth/authorize");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", "https://client.example/callback");
  url.searchParams.set("response_type", "code");
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", "state-1");
  const pending = await createPendingOAuthRequest(env, url, now);
  const approved = await approvePendingOAuthRequest(
    env,
    pending.id,
    userId,
    now,
  );
  return { pending, approved, challenge };
}

async function exchangeCode(
  env: Env,
  code: string,
  verifier: string,
  clientId: string,
  now = Date.now(),
) {
  return exchangeOAuthToken(
    env,
    "https://jobot.example",
    {
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      client_id: clientId,
      redirect_uri: "https://client.example/callback",
    },
    now,
  );
}

describe("MCP rate limiting", () => {
  beforeEach(() => {
    resetRateLimiterForTests();
  });

  it("increments, resets, and caps buckets", () => {
    expect(checkRateLimit("alpha", 2, 1000, 1000)).toMatchObject({
      allowed: true,
      remaining: 1,
    });
    expect(checkRateLimit("alpha", 2, 1000, 1000)).toMatchObject({
      allowed: true,
      remaining: 0,
    });
    const blocked = checkRateLimit("alpha", 2, 1000, 1000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBe(1);
    expect(checkRateLimit("alpha", 2, 1000, 2000).allowed).toBe(true);

    for (let index = 0; index < 10_050; index += 1) {
      checkRateLimit(`bucket-${index}`, 1, 60_000, 1000);
    }
    expect(getRateLimiterBucketCountForTests()).toBeLessThanOrEqual(10_000);
  });

  it("extracts the client IP from proxy headers", () => {
    const cf = new Request("https://jobot.example", {
      headers: { "cf-connecting-ip": "203.0.113.9" },
    });
    expect(extractClientIp(cf)).toBe("203.0.113.9");

    const forwarded = new Request("https://jobot.example", {
      headers: { "x-forwarded-for": "198.51.100.4, 10.0.0.1" },
    });
    expect(extractClientIp(forwarded)).toBe("198.51.100.4");

    expect(extractClientIp(new Request("https://jobot.example"))).toBe(
      "unknown",
    );
  });

  it("rate limits OAuth registration and token endpoints", async () => {
    const mock = createD1Mock();
    const env = makeEnv(mock);
    const { ctx } = makeContext();
    resetRateLimiterForTests();

    const registerBody = JSON.stringify({
      client_name: "Rate Limited",
      redirect_uris: ["https://client.example/callback"],
    });
    for (let index = 0; index < 20; index += 1) {
      const response = await handleMcpOrOAuthRequest(
        new Request("https://jobot.example/oauth/register", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "cf-connecting-ip": "203.0.113.50",
          },
          body: registerBody,
        }),
        env,
        ctx,
      );
      expect(response?.status).toBe(201);
    }
    const registerLimited = await handleMcpOrOAuthRequest(
      new Request("https://jobot.example/oauth/register", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "cf-connecting-ip": "203.0.113.50",
        },
        body: registerBody,
      }),
      env,
      ctx,
    );
    expect(registerLimited?.status).toBe(429);

    for (let index = 0; index < 60; index += 1) {
      const response = await handleMcpOrOAuthRequest(
        new Request("https://jobot.example/oauth/token", {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            "cf-connecting-ip": "203.0.113.51",
          },
          body: "grant_type=authorization_code&code=nope",
        }),
        env,
        ctx,
      );
      expect(response?.status).toBe(400);
    }
    const tokenLimited = await handleMcpOrOAuthRequest(
      new Request("https://jobot.example/oauth/token", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "cf-connecting-ip": "203.0.113.51",
        },
        body: "grant_type=authorization_code&code=nope",
      }),
      env,
      ctx,
    );
    expect(tokenLimited?.status).toBe(429);

    mock.close();
  });
});

describe("MCP validation", () => {
  it("parses scopes and enforces strict IDs", () => {
    expect(parseScopes("jobs:read profile:write bogus")).toEqual([
      "jobs:read",
      "profile:write",
    ]);
    expect(hasScope(["jobs:read"], "jobs:read")).toBe(true);
    expect(hasScope("profile:read", "profile:read")).toBe(true);

    expect(validateJobId("job-abc.123:xyz")).toBe("job-abc.123:xyz");
    expect(validateRadarId("radar_1")).toBe("radar_1");
    for (const invalid of ["has space", "has,comma", "line\nbreak", ""]) {
      expect(() => validateJobId(invalid)).toThrow(McpError);
      expect(() => validateRadarId(invalid)).toThrow(McpError);
    }
    expect(() => validateJobId("x".repeat(129))).toThrow(McpError);
  });

  it("validates redirect URIs and PKCE challenges", () => {
    expect(validateRedirectUri("https://client.example/cb")).toBe(true);
    expect(validateRedirectUri("http://localhost:3000/cb")).toBe(true);
    expect(validateRedirectUri("http://127.0.0.1:8080/cb")).toBe(true);
    expect(validateRedirectUri("http://[::1]:9000/cb")).toBe(true);
    expect(validateRedirectUri("http://localhost/cb")).toBe(false);
    expect(validateRedirectUri("http://example.com:80/cb")).toBe(false);
    expect(validateRedirectUri("https://user:pass@example.com/cb")).toBe(false);
    expect(validateRedirectUri("https://example.com/cb#frag")).toBe(false);

    expect(validateCodeChallenge("a".repeat(43))).toBe(true);
    expect(validateCodeChallenge("a".repeat(42))).toBe(false);
    expect(validateCodeChallenge("a".repeat(129))).toBe(false);
    expect(validateCodeChallenge(`${"a".repeat(42)}+`)).toBe(false);
  });
});

describe("MCP authentication", () => {
  let mock: D1Mock;
  let env: Env;

  beforeEach(() => {
    mock = createD1Mock();
    env = makeEnv(mock);
  });

  afterEach(() => {
    mock.close();
  });

  it("compares hex hashes in constant time", () => {
    expect(constantTimeHexEqual("a".repeat(64), "a".repeat(64))).toBe(true);
    expect(constantTimeHexEqual("a".repeat(64), "b".repeat(64))).toBe(false);
    expect(constantTimeHexEqual("not-hex", "not-hex")).toBe(false);
  });

  it("authenticates, throttles, lists, and revokes API keys", async () => {
    const { user } = await createUser(env);
    const created = await createUserApiKey(env, user.id, "My Key");
    expect(created.token.startsWith(API_KEY_PREFIX)).toBe(true);

    const { ctx, waiting } = makeContext();
    const auth = await authenticateMcpRequest(
      mcpRequest("/mcp", created.token),
      env,
      ctx,
    );
    expect(auth).toMatchObject({
      kind: "api_key",
      userId: user.id,
    });
    await Promise.all(waiting);

    const stored = mock.raw
      .prepare("SELECT last_used_at FROM user_api_keys WHERE id = ?")
      .get(created.id) as { last_used_at: string | null };
    expect(stored.last_used_at).toBeTruthy();

    const second = makeContext();
    await authenticateMcpRequest(
      mcpRequest("/mcp", created.token),
      env,
      second.ctx,
    );
    expect(second.waiting).toHaveLength(0);

    expect(await listUserApiKeys(env, user.id)).toHaveLength(1);
    expect(await revokeUserApiKey(env, user.id, created.id)).toBe(true);
    expect(await revokeUserApiKey(env, user.id, created.id)).toBe(false);
    expect(
      await authenticateMcpRequest(
        mcpRequest("/mcp", created.token),
        env,
      ),
    ).toBeNull();
    expect(
      await authenticateMcpRequest(
        mcpRequest("/mcp", `${API_KEY_PREFIX}invalid`),
        env,
      ),
    ).toBeNull();
  });

  it("returns OAuth challenges with resource metadata", async () => {
    const getResponse = withMcpOAuthChallenge(
      new Request("https://jobot.example/mcp"),
    );
    expect(getResponse.status).toBe(401);
    expect(getResponse.headers.get("www-authenticate")).toContain(
      "/.well-known/oauth-protected-resource/mcp",
    );
    expect(getResponse.headers.get("access-control-expose-headers")).toBe(
      "WWW-Authenticate",
    );

    const postResponse = withMcpOAuthChallenge(
      new Request("https://jobot.example/mcp", { method: "POST" }),
      { jsonRpc: true, id: 7 },
    );
    const body = (await postResponse.json()) as {
      id: number;
      error: { code: number; data: { _meta: Record<string, string> } };
    };
    expect(body.id).toBe(7);
    expect(body.error.code).toBe(-32001);
    expect(
      body.error.data._meta["mcp/www_authenticate"],
    ).toContain("resource_metadata");
  });
});

describe("OAuth discovery and dynamic client registration", () => {
  let mock: D1Mock;
  let env: Env;

  beforeEach(() => {
    mock = createD1Mock();
    env = makeEnv(mock);
    resetRateLimiterForTests();
  });

  afterEach(() => {
    mock.close();
  });

  it("serves protected resource and authorization server metadata", async () => {
    const resource = getProtectedResourceMetadata("https://jobot.example");
    expect(resource.resource).toBe("https://jobot.example/mcp");
    expect(resource.scopes_supported).toEqual([...MCP_SCOPES]);

    const server = getAuthorizationServerMetadata("https://jobot.example");
    expect(server.authorization_endpoint).toBe(
      "https://jobot.example/oauth/authorize",
    );
    expect(server.token_endpoint).toBe("https://jobot.example/oauth/token");
    expect(server.code_challenge_methods_supported).toEqual(["S256"]);

    const { ctx } = makeContext();
    const response = await handleMcpOrOAuthRequest(
      new Request(
        "https://jobot.example/.well-known/oauth-protected-resource/mcp",
      ),
      env,
      ctx,
    );
    expect(response?.status).toBe(200);
    const body = (await response?.json()) as { resource: string };
    expect(body.resource).toBe("https://jobot.example/mcp");
  });

  it("registers clients strictly", async () => {
    const client = await registerClient(env);
    expect(client.client_id).toMatch(/^jobot_client_/);
    expect(client.token_endpoint_auth_method).toBe("none");
    expect(client.redirect_uris).toEqual([
      "https://client.example/callback",
    ]);

    await expect(
      registerOAuthClient(env, {
        redirect_uris: ["http://evil.example/cb"],
      }),
    ).rejects.toMatchObject({ message: "invalid_client_metadata" });
    await expect(
      registerOAuthClient(env, {
        redirect_uris: ["https://client.example/cb#frag"],
      }),
    ).rejects.toMatchObject({ message: "invalid_client_metadata" });
    await expect(
      registerOAuthClient(env, {
        redirect_uris: ["https://user:pass@client.example/cb"],
      }),
    ).rejects.toMatchObject({ message: "invalid_client_metadata" });
    await expect(
      registerOAuthClient(env, {
        redirect_uris: [
          "https://client.example/cb",
          "https://client.example/cb",
        ],
      }),
    ).rejects.toMatchObject({ message: "invalid_client_metadata" });
    await expect(
      registerOAuthClient(env, {
        redirect_uris: Array.from(
          { length: 21 },
          (_, index) => `https://client.example/cb${index}`,
        ),
      }),
    ).rejects.toMatchObject({ message: "invalid_client_metadata" });
    await expect(
      registerOAuthClient(env, {
        redirect_uris: ["https://client.example/cb"],
        token_endpoint_auth_method: "client_secret_basic",
      }),
    ).rejects.toMatchObject({ message: "invalid_client_metadata" });

    const { ctx } = makeContext();
    const response = await handleMcpOrOAuthRequest(
      new Request("https://jobot.example/oauth/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_name: "Handler Client",
          redirect_uris: ["https://client.example/handler"],
        }),
      }),
      env,
      ctx,
    );
    expect(response?.status).toBe(201);
    expect(response?.headers.get("cache-control")).toBe("no-store");
  });
});

describe("OAuth authorization, PKCE exchange, and refresh rotation", () => {
  let mock: D1Mock;
  let env: Env;

  beforeEach(() => {
    mock = createD1Mock();
    env = makeEnv(mock);
    resetRateLimiterForTests();
  });

  afterEach(() => {
    mock.close();
  });

  it("authorizes, approves, denies, and expires pending requests", async () => {
    const { user } = await createUser(env);
    const client = await registerClient(env);
    const verifier = randomToken(32);
    const challenge = await computeCodeChallenge(verifier);

    const authorizeUrl = new URL("https://jobot.example/oauth/authorize");
    authorizeUrl.searchParams.set("client_id", client.client_id);
    authorizeUrl.searchParams.set(
      "redirect_uri",
      "https://client.example/callback",
    );
    authorizeUrl.searchParams.set("response_type", "code");
    authorizeUrl.searchParams.set("code_challenge", challenge);
    authorizeUrl.searchParams.set("code_challenge_method", "S256");
    authorizeUrl.searchParams.set("state", "abc");

    const { ctx } = makeContext();
    const authorizeResponse = await handleMcpOrOAuthRequest(
      new Request(authorizeUrl),
      env,
      ctx,
    );
    expect(authorizeResponse?.status).toBe(302);
    expect(authorizeResponse?.headers.get("access-control-allow-origin")).toBeNull();
    const location = authorizeResponse?.headers.get("location") ?? "";
    expect(location.startsWith("/connect?oauth_request_id=")).toBe(true);
    const requestId = decodeURIComponent(location.split("=")[1] ?? "");

    const info = await getPendingOAuthRequestInfo(env, requestId);
    expect(info?.clientId).toBe(client.client_id);

    const approved = await approvePendingOAuthRequest(env, requestId, user.id);
    expect(approved.code).toMatch(/^jobot_code_/);
    expect(approved.clientName).toBe(client.client_name);
    expect(await getPendingOAuthRequestInfo(env, requestId)).toBeNull();

    const denyUrl = new URL("https://jobot.example/oauth/deny");
    denyUrl.searchParams.set("client_id", client.client_id);
    denyUrl.searchParams.set("redirect_uri", "https://client.example/callback");
    denyUrl.searchParams.set("response_type", "code");
    denyUrl.searchParams.set("code_challenge", challenge);
    denyUrl.searchParams.set("code_challenge_method", "S256");
    denyUrl.searchParams.set("state", "deny-state");
    const pending = await createPendingOAuthRequest(env, denyUrl);
    const denyGet = await handleMcpOrOAuthRequest(
      new Request(`https://jobot.example/oauth/deny?id=${encodeURIComponent(pending.id)}`, {
        method: "GET",
      }),
      env,
      ctx,
    );
    expect(denyGet?.status).toBe(405);
    expect(denyGet?.headers.get("access-control-allow-origin")).toBeNull();

    const denyCrossOrigin = await handleMcpOrOAuthRequest(
      new Request("https://jobot.example/oauth/deny", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          origin: "https://evil.example",
        },
        body: new URLSearchParams({ id: pending.id }).toString(),
      }),
      env,
      ctx,
    );
    expect(denyCrossOrigin?.status).toBe(403);
    expect(denyCrossOrigin?.headers.get("access-control-allow-origin")).toBeNull();

    const denyResponse = await handleMcpOrOAuthRequest(
      new Request("https://jobot.example/oauth/deny", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          origin: "https://jobot.example",
        },
        body: new URLSearchParams({ id: pending.id }).toString(),
      }),
      env,
      ctx,
    );
    expect(denyResponse?.status).toBe(302);
    expect(denyResponse?.headers.get("access-control-allow-origin")).toBeNull();
    const denyLocation = denyResponse?.headers.get("location") ?? "";
    expect(denyLocation).toContain("error=access_denied");
    expect(denyLocation).toContain("state=deny-state");
    expect(await denyPendingOAuthRequest(env, pending.id)).toBe(false);

    const expired = await createPendingOAuthRequest(env, denyUrl);
    mock.raw
      .prepare("UPDATE oauth_pending_requests SET expires_at = ? WHERE id = ?")
      .run("2000-01-01T00:00:00.000Z", expired.id);
    await expect(
      approvePendingOAuthRequest(env, expired.id, user.id),
    ).rejects.toMatchObject({ message: "invalid_request" });
  });

  it("exchanges authorization codes with PKCE S256 and single use", async () => {
    const { user } = await createUser(env);
    const client = await registerClient(env);
    const verifier = randomToken(32);
    const { approved } = await authorizeForUser(
      env,
      client.client_id,
      user.id,
      verifier,
    );

    await expect(
      exchangeCode(env, approved.code, randomToken(32), client.client_id),
    ).rejects.toMatchObject({ message: "invalid_grant" });

    const tokens = await exchangeCode(
      env,
      approved.code,
      verifier,
      client.client_id,
    );
    expect(tokens.access_token).toMatch(/^jobot_oauth_/);
    expect(tokens.refresh_token).toMatch(/^jobot_refresh_/);
    expect(tokens.token_type).toBe("Bearer");
    expect(tokens.expires_in).toBe(86_400);
    expect(tokens.scope).toBe("jobs:read profile:read");

    await expect(
      exchangeCode(env, approved.code, verifier, client.client_id),
    ).rejects.toMatchObject({ message: "invalid_grant" });

    const other = await authorizeForUser(
      env,
      client.client_id,
      user.id,
      verifier,
    );
    await expect(
      exchangeOAuthToken(
        env,
        "https://jobot.example",
        {
          grant_type: "authorization_code",
          code: other.approved.code,
          code_verifier: verifier,
          client_id: client.client_id,
          redirect_uri: "https://client.example/other",
        },
      ),
    ).rejects.toMatchObject({ message: "invalid_grant" });
  });

  it("rotates refresh tokens without forking and revokes on late replay", async () => {
    const { user } = await createUser(env);
    const client = await registerClient(env);
    const verifier = randomToken(32);
    const start = Date.now();
    const { approved } = await authorizeForUser(
      env,
      client.client_id,
      user.id,
      verifier,
      start,
    );
    const tokens = await exchangeCode(
      env,
      approved.code,
      verifier,
      client.client_id,
      start,
    );

    const refresh = (token: string, now: number, clientId = client.client_id) =>
      exchangeOAuthToken(
        env,
        "https://jobot.example",
        {
          grant_type: "refresh_token",
          refresh_token: token,
          ...(clientId ? { client_id: clientId } : {}),
        },
        now,
      );

    // Requires matching client_id on refresh
    await expect(
      refresh(tokens.refresh_token, start + 500, ""),
    ).rejects.toMatchObject({ message: "invalid_grant" });

    // Concurrent refresh inside grace window must NOT fork a second row
    const [first, second] = await Promise.all([
      refresh(tokens.refresh_token, start + 1000),
      refresh(tokens.refresh_token, start + 1000),
    ]);
    expect(first.access_token).not.toBe(second.access_token);
    expect(first.refresh_token).not.toBe(second.refresh_token);
    expect(first.refresh_token).not.toBe(tokens.refresh_token);
    const rowCount = mock.raw
      .prepare("SELECT COUNT(*) AS count FROM oauth_access_tokens")
      .get() as { count: number };
    expect(Number(rowCount.count)).toBe(1);

    // Latest token rotates cleanly
    const third = await refresh(second.refresh_token, start + 2000);
    expect(third.access_token).toMatch(/^jobot_oauth_/);

    // Replaying rotated token outside grace window rejects AND revokes active token
    await expect(
      refresh(second.refresh_token, start + 64_000),
    ).rejects.toMatchObject({ message: "invalid_grant" });
    await expect(
      refresh(third.refresh_token, start + 65_000),
    ).rejects.toMatchObject({ message: "invalid_grant" });
  });

  it("enforces strict /mcp resource path and client grant_types", async () => {
    const { user } = await createUser(env);
    const client = await registerClient(env);
    const verifier = randomToken(32);
    const challenge = await computeCodeChallenge(verifier);

    const badResourceUrl = new URL("https://jobot.example/oauth/authorize");
    badResourceUrl.searchParams.set("client_id", client.client_id);
    badResourceUrl.searchParams.set("redirect_uri", "https://client.example/callback");
    badResourceUrl.searchParams.set("response_type", "code");
    badResourceUrl.searchParams.set("code_challenge", challenge);
    badResourceUrl.searchParams.set("code_challenge_method", "S256");
    badResourceUrl.searchParams.set("resource", "https://jobot.example/evil/mcp");
    await expect(
      createPendingOAuthRequest(env, badResourceUrl),
    ).rejects.toMatchObject({ message: "invalid_target" });

    // Token with tampered non-exact resource path must fail authentication
    const { approved } = await authorizeForUser(env, client.client_id, user.id, verifier);
    const tokens = await exchangeCode(env, approved.code, verifier, client.client_id);
    mock.raw
      .prepare("UPDATE oauth_access_tokens SET resource = ?")
      .run("https://jobot.example/fake/mcp");
    expect(
      await authenticateMcpRequest(mcpRequest("/mcp", tokens.access_token), env),
    ).toBeNull();

    // Client without refresh_token grant cannot refresh
    const authOnlyClient = await registerOAuthClient(env, {
      client_name: "Auth Only",
      redirect_uris: ["https://client.example/callback"],
      grant_types: ["authorization_code"],
    });
    const authOnly = await authorizeForUser(env, authOnlyClient.client_id, user.id, verifier);
    const authOnlyTokens = await exchangeCode(
      env,
      authOnly.approved.code,
      verifier,
      authOnlyClient.client_id,
    );
    await expect(
      exchangeOAuthToken(env, "https://jobot.example", {
        grant_type: "refresh_token",
        refresh_token: authOnlyTokens.refresh_token,
        client_id: authOnlyClient.client_id,
      }),
    ).rejects.toMatchObject({ message: "unauthorized_client" });
  });

  it("caps active API keys per user at 20", async () => {
    const { user } = await createUser(env, "key-cap");
    for (let index = 0; index < 20; index += 1) {
      await createUserApiKey(env, user.id, `Key ${index}`);
    }
    await expect(
      createUserApiKey(env, user.id, "Key 21"),
    ).rejects.toMatchObject({ message: "api_key_limit_reached" });
  });

  it("lists and revokes OAuth connections and rejects non-MCP paths", async () => {
    const { user } = await createUser(env);
    const client = await registerClient(env);
    const verifier = randomToken(32);
    const { approved } = await authorizeForUser(
      env,
      client.client_id,
      user.id,
      verifier,
    );
    const tokens = await exchangeCode(
      env,
      approved.code,
      verifier,
      client.client_id,
    );

    const auth = await authenticate(env, tokens.access_token);
    expect(auth).toMatchObject({ kind: "oauth", userId: user.id });
    expect(
      await authenticateMcpRequest(
        mcpRequest("/api/jobs", tokens.access_token),
        env,
      ),
    ).toBeNull();

    const connections = await listUserOAuthConnections(env, user.id);
    expect(connections).toHaveLength(1);
    expect(connections[0]?.clientName).toBe("Test Client");

    expect(
      await revokeUserOAuthConnection(env, user.id, connections[0].id),
    ).toBe(true);
    expect(await listUserOAuthConnections(env, user.id)).toHaveLength(0);
    expect(
      await authenticateMcpRequest(
        mcpRequest("/mcp", tokens.access_token),
        env,
      ),
    ).toBeNull();
  });
});

describe("MCP handler transport", () => {
  let mock: D1Mock;
  let env: Env;

  beforeEach(() => {
    mock = createD1Mock();
    env = makeEnv(mock);
    resetRateLimiterForTests();
  });

  afterEach(() => {
    mock.close();
  });

  it("challenges unauthenticated GET and POST requests", async () => {
    const { ctx } = makeContext();
    const getResponse = await handleMcpOrOAuthRequest(
      new Request("https://jobot.example/mcp"),
      env,
      ctx,
    );
    expect(getResponse?.status).toBe(401);
    expect(getResponse?.headers.get("www-authenticate")).toContain(
      "resource_metadata",
    );

    const postResponse = await handleMcpOrOAuthRequest(
      new Request("https://jobot.example/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "initialize" }),
      }),
      env,
      ctx,
    );
    expect(postResponse?.status).toBe(401);
    const body = (await postResponse?.json()) as {
      id: number;
      error: { code: number; data: { _meta: Record<string, string> } };
    };
    expect(body.id).toBe(9);
    expect(body.error.code).toBe(-32001);
    expect(body.error.data._meta["mcp/www_authenticate"]).toContain(
      "resource_metadata",
    );
  });

  it("streams the SSE endpoint and handles JSON-RPC POST messages", async () => {
    const { user } = await createUser(env);
    const key = await createUserApiKey(env, user.id, "Transport Key");
    const { ctx } = makeContext();

    const controller = new AbortController();
    const sseResponse = await handleMcpOrOAuthRequest(
      new Request("https://jobot.example/mcp/sse", {
        headers: { authorization: `Bearer ${key.token}` },
        signal: controller.signal,
      }),
      env,
      ctx,
    );
    expect(sseResponse?.status).toBe(200);
    expect(sseResponse?.headers.get("content-type")).toContain(
      "text/event-stream",
    );
    const reader = sseResponse?.body?.getReader();
    const firstChunk = await reader?.read();
    const text = new TextDecoder().decode(firstChunk?.value);
    expect(text).toContain("event: endpoint");
    expect(text).toContain("data: /mcp");
    controller.abort();
    await reader?.cancel().catch(() => {});

    const getMcp = await handleMcpOrOAuthRequest(
      new Request("https://jobot.example/mcp", {
        headers: { authorization: `Bearer ${key.token}` },
      }),
      env,
      ctx,
    );
    expect(getMcp?.status).toBe(405);
    expect(getMcp?.headers.get("allow")).toBe("POST, OPTIONS");

    const initialize = await postMcp(env, ctx, key.token, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "vitest", version: "1" },
      },
    });
    const initializeBody = (await initialize.json()) as {
      result: { protocolVersion: string; serverInfo: { name: string } };
    };
    expect(initializeBody.result.protocolVersion).toBe("2025-03-26");
    expect(initializeBody.result.serverInfo.name).toBe("jobot-mcp");

    const initialized = await postMcp(env, ctx, key.token, {
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    expect(initialized.status).toBe(202);

    const ping = await postMcp(env, ctx, key.token, {
      jsonrpc: "2.0",
      id: 2,
      method: "ping",
    });
    expect((await ping.json()) as { result: unknown }).toMatchObject({
      result: {},
    });

    const tools = await postMcp(env, ctx, key.token, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/list",
    });
    const toolsBody = (await tools.json()) as {
      result: { tools: Array<{ name: string }> };
    };
    expect(toolsBody.result.tools.map((tool) => tool.name)).toContain(
      "search_jobs",
    );

    const prompts = await postMcp(env, ctx, key.token, {
      jsonrpc: "2.0",
      id: 4,
      method: "prompts/list",
    });
    const promptsBody = (await prompts.json()) as {
      result: { prompts: Array<{ name: string }> };
    };
    expect(promptsBody.result.prompts).toHaveLength(MCP_PROMPTS.length);

    const prompt = await postMcp(env, ctx, key.token, {
      jsonrpc: "2.0",
      id: 5,
      method: "prompts/get",
      params: { name: "find_jobs", arguments: { query: "typescript" } },
    });
    const promptBody = (await prompt.json()) as {
      result: { messages: Array<{ content: { text: string } }> };
    };
    expect(promptBody.result.messages[0]?.content.text).toContain(
      "typescript",
    );

    const ssePost = await postMcp(
      env,
      ctx,
      key.token,
      { jsonrpc: "2.0", id: 6, method: "ping" },
      "text/event-stream",
    );
    expect(ssePost.headers.get("content-type")).toContain("text/event-stream");
    expect(await ssePost.text()).toContain("event: message");
  });

  it("advertises version 1.1.0, tool list changes, and all 18 well-formed tool schemas", async () => {
    const { user } = await createUser(env);
    const key = await createUserApiKey(env, user.id, "Schema Key");
    const { ctx } = makeContext();

    const initialize = await postMcp(env, ctx, key.token, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "vitest", version: "1" },
      },
    });
    const initializeBody = (await initialize.json()) as {
      result: {
        capabilities: { tools: { listChanged: boolean } };
        serverInfo: { name: string; version: string };
      };
    };
    expect(initializeBody.result.serverInfo).toMatchObject({
      name: "jobot-mcp",
      version: "1.1.0",
    });
    expect(initializeBody.result.capabilities.tools.listChanged).toBe(true);

    const response = await postMcp(env, ctx, key.token, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
    });
    const body = (await response.json()) as {
      result: {
        tools: Array<{
          name: string;
          inputSchema: Record<string, unknown>;
        }>;
      };
    };
    expect(body.result.tools.map((tool) => tool.name)).toEqual([
      "search_jobs",
      "get_job_details",
      "get_my_interests",
      "update_my_interests",
      "get_personalized_jobs",
      "list_my_radars",
      "run_radar",
      "save_radar",
      "list_saved_jobs",
      "set_job_state",
      "get_radar_stats",
      "discover_jobs_nl",
      "list_candidate_profiles",
      "upsert_candidate_profile",
      "analyze_job_match",
      "list_pipeline",
      "update_pipeline_stage",
      "submit_job_feedback",
    ]);

    const problems: string[] = [];
    const walkSchema = (node: unknown, path: string): void => {
      if (!node || typeof node !== "object") {
        return;
      }
      const record = node as Record<string, unknown>;
      if (Array.isArray(record.type)) {
        problems.push(`${path}: array-typed "type"`);
      }
      if (
        record.type === "object" &&
        record.properties === undefined &&
        record.additionalProperties === undefined
      ) {
        problems.push(`${path}: object without properties/additionalProperties`);
      }
      if (record.type === "array" && record.items === undefined) {
        problems.push(`${path}: array without items`);
      }
      if (record.properties && typeof record.properties === "object") {
        for (const [name, value] of Object.entries(
          record.properties as Record<string, unknown>,
        )) {
          walkSchema(value, `${path}.properties.${name}`);
        }
      }
      if (record.items !== undefined) {
        walkSchema(record.items, `${path}.items`);
      }
      for (const combinator of ["anyOf", "oneOf", "allOf"]) {
        const branches = record[combinator];
        if (Array.isArray(branches)) {
          branches.forEach((branch, index) =>
            walkSchema(branch, `${path}.${combinator}[${index}]`),
          );
        }
      }
    };
    for (const tool of body.result.tools) {
      expect(tool.inputSchema.type).toBe("object");
      walkSchema(tool.inputSchema, tool.name);
    }
    expect(problems).toEqual([]);
  });
});

describe("MCP tools", () => {
  let mock: D1Mock;
  let env: Env;
  let userId: string;
  let auth: McpAuth;

  beforeEach(async () => {
    mock = createD1Mock();
    env = makeEnv(mock);
    resetRateLimiterForTests();
    const created = await createUser(env);
    userId = created.user.id;
    const key = await createUserApiKey(env, userId, "Tools Key");
    auth = await authenticate(env, key.token);
  });

  afterEach(() => {
    mock.close();
  });

  it("searches jobs, hides hidden jobs, and returns details", async () => {
    const now = new Date().toISOString();
    await insertJob(env, {
      id: "job-a",
      title: "TypeScript Backend Engineer",
      postedAt: now,
      firstSeenAt: now,
      tagsJson: JSON.stringify(["typescript", "backend"]),
      tagsText: "typescript backend",
      salaryMin: 100_000,
    });
    await insertJob(env, {
      id: "job-b",
      title: "React Frontend Engineer",
      roleCategory: "frontend",
      tagsJson: JSON.stringify(["react"]),
      tagsText: "react",
      salaryMin: 90_000,
    });
    await insertJob(env, {
      id: "job-c",
      title: "Hidden TypeScript Backend Engineer",
      tagsJson: JSON.stringify(["typescript"]),
      tagsText: "typescript",
      salaryMin: 120_000,
    });
    await setUserJobState(env, userId, "job-c", "hidden");

    const byQuery = (await executeToolCall(
      "search_jobs",
      { q: "typescript" },
      auth,
      env,
    )) as { jobs: Array<{ id: string }> };
    expect(byQuery.jobs.map((job) => job.id)).toEqual(["job-a"]);

    const byRole = (await executeToolCall(
      "search_jobs",
      { role: "backend" },
      auth,
      env,
    )) as { jobs: Array<{ id: string }> };
    expect(byRole.jobs.map((job) => job.id)).toEqual(["job-a"]);

    const details = (await executeToolCall(
      "get_job_details",
      { job_id: "job-a" },
      auth,
      env,
    )) as { job: { title: string } };
    expect(details.job.title).toBe("TypeScript Backend Engineer");

    await expect(
      executeToolCall("get_job_details", { job_id: "bad id" }, auth, env),
    ).rejects.toMatchObject({ code: -32602, message: "invalid_job_id" });
    await expect(
      executeToolCall("get_job_details", { job_id: "a,b" }, auth, env),
    ).rejects.toMatchObject({ message: "invalid_job_id" });
    await expect(
      executeToolCall("get_job_details", { job_id: "missing" }, auth, env),
    ).rejects.toMatchObject({ message: "job_not_found" });
  });

  it("manages interests and personalized recommendations", async () => {
    const now = new Date().toISOString();
    await insertJob(env, {
      id: "job-match",
      title: "TypeScript Backend Engineer",
      postedAt: now,
      firstSeenAt: now,
      tagsJson: JSON.stringify(["typescript"]),
      tagsText: "typescript",
    });
    await insertJob(env, {
      id: "job-hidden",
      title: "TypeScript Backend Engineer Hidden",
      tagsJson: JSON.stringify(["typescript"]),
      tagsText: "typescript",
    });
    await insertJob(env, {
      id: "job-other",
      title: "React Frontend Engineer",
      roleCategory: "frontend",
      tagsJson: JSON.stringify(["react"]),
      tagsText: "react",
    });
    await setUserJobState(env, userId, "job-hidden", "hidden");

    const initial = (await executeToolCall(
      "get_my_interests",
      {},
      auth,
      env,
    )) as { interests: { roles: string[] } };
    expect(initial.interests.roles).toEqual([]);

    const updated = (await executeToolCall(
      "update_my_interests",
      {
        interests: {
          roles: ["backend"],
          workModes: ["remote"],
          skills: ["typescript"],
          salaryOnly: false,
        },
      },
      auth,
      env,
    )) as { interests: { roles: string[]; skills: string[] } };
    expect(updated.interests.roles).toEqual(["backend"]);
    expect(updated.interests.skills).toEqual(["typescript"]);

    const personalized = (await executeToolCall(
      "get_personalized_jobs",
      {},
      auth,
      env,
    )) as {
      jobs: Array<{
        id: string;
        eligibility_status: string;
        geo_eligibility: string;
        missing_requirements: string[];
        reasons: string[];
        score_components?: Record<string, unknown>;
      }>;
    };
    const ids = personalized.jobs.map((job) => job.id);
    expect(ids).toContain("job-match");
    expect(ids).not.toContain("job-hidden");
    expect(personalized.jobs.length).toBeGreaterThan(0);
    for (const job of personalized.jobs) {
      expect(Array.isArray(job.missing_requirements)).toBe(true);
      expect(
        job.missing_requirements.every((entry) => typeof entry === "string"),
      ).toBe(true);
      expect(Array.isArray(job.reasons)).toBe(true);
      expect([
        "eligible",
        "stretch",
        "uncertain",
        "ineligible",
      ]).toContain(job.eligibility_status);
      expect(["eligible", "ineligible", "uncertain"]).toContain(
        job.geo_eligibility,
      );
      if (job.score_components !== undefined) {
        expect(typeof job.score_components).toBe("object");
      }
    }

    const limitedAuth: McpAuth = {
      kind: "oauth",
      userId,
      scopes: ["jobs:read"],
    };
    await expect(
      executeToolCall("update_my_interests", { interests: {} }, limitedAuth, env),
    ).rejects.toMatchObject({
      code: -32003,
      message: "insufficient_scope",
    });
  });

  it("returns consistent recommendation fields from analyze_job_match", async () => {
    const now = new Date().toISOString();
    await insertJob(env, {
      id: "job-analyze",
      title: "TypeScript Backend Engineer",
      postedAt: now,
      firstSeenAt: now,
      tagsJson: JSON.stringify(["typescript"]),
      tagsText: "typescript",
    });

    const result = (await executeToolCall(
      "analyze_job_match",
      { job_id: "job-analyze" },
      auth,
      env,
    )) as {
      eligibility_status: string;
      geo_eligibility: string;
      missing_requirements: string[];
      reasons: string[];
      match: {
        eligibility_status: string;
        geo_eligibility: string;
        missing_requirements: string[];
        reasons: string[];
      };
    };

    expect(Array.isArray(result.missing_requirements)).toBe(true);
    expect(Array.isArray(result.reasons)).toBe(true);
    expect(["eligible", "stretch", "uncertain", "ineligible"]).toContain(
      result.eligibility_status,
    );
    expect(["eligible", "ineligible", "uncertain"]).toContain(
      result.geo_eligibility,
    );
    expect(result.match.missing_requirements).toEqual(
      result.missing_requirements,
    );
    expect(result.match.eligibility_status).toBe(result.eligibility_status);
    expect(result.match.geo_eligibility).toBe(result.geo_eligibility);
  });

  it("lists, runs, saves radars, and returns stats", async () => {
    await insertJob(env, {
      id: "job-radar",
      title: "TypeScript Backend Engineer",
      experienceLevel: "entry",
      intelligenceJson: JSON.stringify({ geoScope: "remote_worldwide" }),
      tagsJson: JSON.stringify(["typescript"]),
      tagsText: "typescript",
    });
    await insertJob(env, {
      id: "job-radar-mid-restricted",
      title: "TypeScript Backend Engineer (US Only)",
      experienceLevel: "mid",
      intelligenceJson: JSON.stringify({ geoScope: "remote_us_only", eligibleCountries: ["US"] }),
      tagsJson: JSON.stringify(["typescript"]),
      tagsText: "typescript",
    });
    await insertJob(env, {
      id: "job-hidden-radar",
      title: "Hidden TypeScript Backend Engineer",
      experienceLevel: "entry",
      intelligenceJson: JSON.stringify({ geoScope: "remote_worldwide" }),
      tagsJson: JSON.stringify(["typescript"]),
      tagsText: "typescript",
    });
    await setUserJobState(env, userId, "job-hidden-radar", "hidden");

    const initial = (await executeToolCall(
      "list_my_radars",
      {},
      auth,
      env,
    )) as { radars: Array<{ id: string; builtin: boolean }> };
    expect(
      initial.radars.some(
        (radar) => radar.id === "starter-remote-ts-rust" && radar.builtin,
      ),
    ).toBe(true);

    const saved = (await executeToolCall(
      "save_radar",
      {
        name: "My Backend Radar",
        filters: {
          role: "backend",
          mode: "remote",
          tags: ["typescript"],
        },
      },
      auth,
      env,
    )) as { radar: { id: string; name: string } };
    expect(saved.radar.name).toBe("My Backend Radar");

    const listed = (await executeToolCall(
      "list_my_radars",
      {},
      auth,
      env,
    )) as { radars: Array<{ id: string; name: string }> };
    expect(listed.radars.some((radar) => radar.id === saved.radar.id)).toBe(
      true,
    );

    const run = (await executeToolCall(
      "run_radar",
      { radar_id: saved.radar.id },
      auth,
      env,
    )) as { jobs: Array<{ id: string }> };
    expect(run.jobs.map((job) => job.id).sort()).toEqual([
      "job-radar",
      "job-radar-mid-restricted",
    ]);

    const starter = (await executeToolCall(
      "run_radar",
      { radar_id: "starter-remote-ts-rust" },
      auth,
      env,
    )) as { jobs: Array<{ id: string }> };
    expect(starter.jobs.map((job) => job.id)).toEqual(["job-radar"]);

    const stats = (await executeToolCall(
      "get_radar_stats",
      {},
      auth,
      env,
    )) as {
      activeJobs: number;
      last_completed_ingest_at: string | null;
      deferred_jobs: number;
      budget_exhausted: boolean;
      user: { hidden_jobs: number; radars: number };
    };
    expect(stats.activeJobs).toBe(3);
    expect(stats.user.hidden_jobs).toBe(1);
    expect(stats.user.radars).toBe(1);
    expect(stats).toHaveProperty("last_completed_ingest_at");
    expect(stats.last_completed_ingest_at).toBeNull();
    expect(stats.deferred_jobs).toBe(0);
    expect(stats.budget_exhausted).toBe(false);

    await expect(
      executeToolCall("run_radar", { radar_id: "bad id" }, auth, env),
    ).rejects.toMatchObject({ message: "invalid_radar_id" });
    await expect(
      executeToolCall("run_radar", { radar_id: "missing" }, auth, env),
    ).rejects.toMatchObject({ message: "radar_not_found" });
  });

  it("tracks saved and hidden job states", async () => {
    await insertJob(env, { id: "job-save" });
    await insertJob(env, { id: "job-hide" });

    await executeToolCall(
      "set_job_state",
      { job_id: "job-save", state: "saved" },
      auth,
      env,
    );
    let saved = (await executeToolCall(
      "list_saved_jobs",
      {},
      auth,
      env,
    )) as { jobs: Array<{ id: string }> };
    expect(saved.jobs.map((job) => job.id)).toEqual(["job-save"]);

    await executeToolCall(
      "set_job_state",
      { job_id: "job-hide", state: "hidden" },
      auth,
      env,
    );
    await executeToolCall(
      "set_job_state",
      { job_id: "job-save", state: "none" },
      auth,
      env,
    );
    saved = (await executeToolCall(
      "list_saved_jobs",
      {},
      auth,
      env,
    )) as { jobs: Array<{ id: string }> };
    expect(saved.jobs).toEqual([]);

    await expect(
      executeToolCall(
        "set_job_state",
        { job_id: "job-save", state: "invalid" },
        auth,
        env,
      ),
    ).rejects.toMatchObject({ message: "invalid_job_state" });
  });

  it("exposes tool schemas, annotations, and prompts", () => {
    expect(MCP_TOOLS.map((tool) => tool.name)).toEqual(
      expect.arrayContaining([
        "search_jobs",
        "get_job_details",
        "get_my_interests",
        "update_my_interests",
        "get_personalized_jobs",
        "list_my_radars",
        "run_radar",
        "save_radar",
        "list_saved_jobs",
        "set_job_state",
        "get_radar_stats",
      ]),
    );
    for (const tool of MCP_TOOLS) {
      expect(tool.inputSchema.type).toBe("object");
      expect(typeof tool.annotations.readOnlyHint).toBe("boolean");
      expect(typeof tool.annotations.destructiveHint).toBe("boolean");
      expect(typeof tool.annotations.idempotentHint).toBe("boolean");
      expect(typeof tool.annotations.openWorldHint).toBe("boolean");
    }
    expect(getMcpPrompt("missing")).toBeNull();
    expect(getMcpPrompt("find_jobs", { query: "rust" })?.messages[0]?.content
      .text).toContain("rust");
  });
});

describe("MCP JSON-RPC batch handling and set_job_state schema", () => {
  let mock: D1Mock;
  let env: Env;
  let auth: McpAuth;
  let keyToken: string;

  beforeEach(async () => {
    mock = createD1Mock();
    env = makeEnv(mock);
    resetRateLimiterForTests();
    const created = await createUser(env);
    const key = await createUserApiKey(env, created.user.id, "Batch Key");
    auth = await authenticate(env, key.token);
    keyToken = key.token;
  });

  afterEach(() => {
    mock.close();
  });

  it("returns the JSON array of non-null responses for mixed batches", async () => {
    const { ctx } = makeContext();
    const response = await postMcp(env, ctx, keyToken, [
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { jsonrpc: "2.0", method: "notifications/initialized" },
    ]);
    expect(response.status).toBe(200);
    const body = (await response.json()) as Array<Record<string, unknown>>;
    expect(body).toHaveLength(1);
    expect((body[0] as { result: unknown }).result).toEqual({});
  });

  it("returns 202 for notification-only batches", async () => {
    const { ctx } = makeContext();
    const response = await postMcp(env, ctx, keyToken, [
      { jsonrpc: "2.0", method: "notifications/initialized" },
    ]);
    expect(response.status).toBe(202);
  });

  it("returns -32600 Invalid Request for an empty batch", async () => {
    const { ctx } = makeContext();
    const response = await postMcp(env, ctx, keyToken, []);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      error: { code: number; message: string };
    };
    expect(body.error).toMatchObject({
      code: -32600,
      message: "Invalid Request",
    });
  });

  it("returns -32600 item errors for non-object batch items", async () => {
    const { ctx } = makeContext();
    const response = await postMcp(env, ctx, keyToken, [
      "nope",
      { jsonrpc: "2.0", id: 2, method: "ping" },
    ]);
    expect(response.status).toBe(200);
    const body = (await response.json()) as Array<Record<string, unknown>>;
    expect(body).toHaveLength(2);
    expect((body[0] as { error: { code: number } }).error).toMatchObject({
      code: -32600,
    });
    expect((body[1] as { result: unknown }).result).toEqual({});
  });

  it("exposes set_job_state with a string enum schema and clears on null and none", async () => {
    const tool = MCP_TOOLS.find((entry) => entry.name === "set_job_state");
    expect(tool?.inputSchema).toMatchObject({
      type: "object",
      properties: {
        state: {
          type: "string",
          enum: ["saved", "hidden", "none"],
          description:
            "Job state: 'saved', 'hidden', or 'none' to clear.",
        },
      },
    });
    await insertJob(env, { id: "job-schema" });

    await executeToolCall(
      "set_job_state",
      { job_id: "job-schema", state: "saved" },
      auth,
      env,
    );
    let saved = (await executeToolCall(
      "list_saved_jobs",
      {},
      auth,
      env,
    )) as { jobs: Array<{ id: string }> };
    expect(saved.jobs.map((job) => job.id)).toEqual(["job-schema"]);

    await executeToolCall(
      "set_job_state",
      { job_id: "job-schema", state: null },
      auth,
      env,
    );
    saved = (await executeToolCall(
      "list_saved_jobs",
      {},
      auth,
      env,
    )) as { jobs: Array<{ id: string }> };
    expect(saved.jobs).toEqual([]);

    await executeToolCall(
      "set_job_state",
      { job_id: "job-schema", state: "saved" },
      auth,
      env,
    );
    await executeToolCall(
      "set_job_state",
      { job_id: "job-schema", state: "none" },
      auth,
      env,
    );
    saved = (await executeToolCall(
      "list_saved_jobs",
      {},
      auth,
      env,
    )) as { jobs: Array<{ id: string }> };
    expect(saved.jobs).toEqual([]);
  });

  it("enforces 256 KB body cap, batch cap of 10, batch rate-limit units, and pre-auth rate limit", async () => {
    const { ctx } = makeContext();

    // 256 KB body cap -> 413
    const oversized = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "ping",
      params: { pad: "x".repeat(260 * 1024) },
    });
    const tooLarge = await handleMcpOrOAuthRequest(
      new Request("https://jobot.example/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${keyToken}`,
          "content-type": "application/json",
          "cf-connecting-ip": "203.0.113.80",
        },
        body: oversized,
      }),
      env,
      ctx,
    );
    expect(tooLarge?.status).toBe(413);

    // Batch cap > 10 -> -32600
    const elevenCalls = Array.from({ length: 11 }, (_, idx) => ({
      jsonrpc: "2.0",
      id: idx + 1,
      method: "ping",
    }));
    const batchTooLarge = await postMcp(env, ctx, keyToken, elevenCalls);
    expect(batchTooLarge.status).toBe(200);
    expect((await batchTooLarge.json()) as { error: { code: number } }).toMatchObject({
      error: { code: -32600 },
    });

    // Batch consumes 1 rate-limit unit per batched call (180 limit => 18 batches of 10)
    resetRateLimiterForTests();
    const tenCalls = Array.from({ length: 10 }, (_, idx) => ({
      jsonrpc: "2.0",
      id: idx + 1,
      method: "ping",
    }));
    for (let index = 0; index < 18; index += 1) {
      const ok = await handleMcpOrOAuthRequest(
        new Request("https://jobot.example/mcp", {
          method: "POST",
          headers: {
            authorization: `Bearer ${keyToken}`,
            "content-type": "application/json",
            "cf-connecting-ip": "203.0.113.81",
          },
          body: JSON.stringify(tenCalls),
        }),
        env,
        ctx,
      );
      expect(ok?.status).toBe(200);
    }
    const batchLimited = await handleMcpOrOAuthRequest(
      new Request("https://jobot.example/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${keyToken}`,
          "content-type": "application/json",
          "cf-connecting-ip": "203.0.113.81",
        },
        body: JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "ping" }]),
      }),
      env,
      ctx,
    );
    expect(batchLimited?.status).toBe(429);

    // Pre-auth per-IP rate limit blocks before authenticating (240 limit)
    resetRateLimiterForTests();
    for (let index = 0; index < 240; index += 1) {
      const res = await handleMcpOrOAuthRequest(
        new Request("https://jobot.example/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "cf-connecting-ip": "203.0.113.82",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
        }),
        env,
        ctx,
      );
      expect(res?.status).toBe(401);
    }
    const preAuthLimited = await handleMcpOrOAuthRequest(
      new Request("https://jobot.example/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "cf-connecting-ip": "203.0.113.82",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      }),
      env,
      ctx,
    );
    expect(preAuthLimited?.status).toBe(429);

    // GET /oauth/authorize rate-limited per IP (60 limit)
    resetRateLimiterForTests();
    for (let index = 0; index < 60; index += 1) {
      const res = await handleMcpOrOAuthRequest(
        new Request("https://jobot.example/oauth/authorize", {
          headers: { "cf-connecting-ip": "203.0.113.83" },
        }),
        env,
        ctx,
      );
      expect(res?.status).toBe(400);
      expect(res?.headers.get("access-control-allow-origin")).toBeNull();
    }
    const authLimited = await handleMcpOrOAuthRequest(
      new Request("https://jobot.example/oauth/authorize", {
        headers: { "cf-connecting-ip": "203.0.113.83" },
      }),
      env,
      ctx,
    );
    expect(authLimited?.status).toBe(429);
    expect(authLimited?.headers.get("access-control-allow-origin")).toBeNull();
  });
});
