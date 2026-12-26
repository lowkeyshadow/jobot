import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "../db/queries";
import { jobs } from "../db/schema";
import { computeCodeChallenge, randomToken } from "../lib/google-oauth";
import {
  authenticateMcpRequest,
  createUserApiKey,
  revokeUserApiKey,
  type CreatedApiKey,
  type PublicApiKey,
} from "../lib/mcp/auth";
import {
  approvePendingOAuthRequest,
  createPendingOAuthRequest,
  denyPendingOAuthRequest,
  exchangeOAuthToken,
  getPendingOAuthRequestInfo,
  listUserOAuthConnections,
  registerOAuthClient,
  revokeUserOAuthConnection,
} from "../lib/mcp/oauth";
import { executeToolCall, MCP_TOOLS } from "../lib/mcp/tools";
import { handleMcpOrOAuthRequest } from "../lib/mcp/handler";
import {
  action as approveRouteAction,
} from "../routes/api.oauth.approve";
import { loader as pendingInfoLoader } from "../routes/api.oauth.pending-info";
import {
  loader as connectionsLoader,
  action as connectionsAction,
} from "../routes/api.oauth.connections";
import { action as connectAction, loader as connectLoader } from "../routes/connect";
import {
  loader as mcpKeysLoader,
  action as mcpKeysAction,
} from "../routes/api.mcp-keys";
import {
  loader as toolsLoader,
  action as toolsAction,
} from "../routes/api.v1.tools";
import { loader as profileLoader, action as profileAction } from "../routes/profile";
import { upsertGoogleUserAndCreateSession } from "../lib/session";
import { createD1Mock, type D1Mock } from "./d1Mock";

const ORIGIN = "https://jobot.example";
const CONNECT_URL = `${ORIGIN}/connect`;
const REDIRECT_URI = "https://client.example/callback";

function makeEnv(mock: D1Mock): Env {
  return { DB: mock.d1 } as unknown as Env;
}

function makeContext(mock: D1Mock) {
  const waiting: Promise<unknown>[] = [];
  const env = makeEnv(mock);
  const context = {
    cloudflare: {
      env,
      ctx: {
        waitUntil: (promise: Promise<unknown>) => {
          waiting.push(promise);
        },
        passThroughOnException: () => {},
      },
    },
  };
  return { env, context, waiting };
}

function serverArgs(request: Request, context: unknown): any {
  return { request, params: {}, context };
}

function loaderArgs(request: Request, context: unknown) {
  return serverArgs(request, context);
}

function actionArgs(request: Request, context: unknown) {
  return serverArgs(request, context);
}

async function createUser(env: Env, label = "route") {
  const email = `${label}-${crypto.randomUUID()}@example.com`;
  return upsertGoogleUserAndCreateSession(env, {
    sub: `sub-${email}`,
    email,
    emailVerified: true,
    name: "Route Tester",
    avatarUrl: "",
  });
}

async function registerClient(env: Env) {
  return registerOAuthClient(env, {
    client_name: "Test Client",
    redirect_uris: [REDIRECT_URI],
    token_endpoint_auth_method: "none",
  });
}

async function createPendingRequest(env: Env, clientId: string, now = Date.now()) {
  const url = new URL(`${ORIGIN}/oauth/authorize`);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", REDIRECT_URI);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("code_challenge", "a".repeat(43));
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", "connect-state");
  return createPendingOAuthRequest(env, url, now);
}

async function mintAccessToken(
  env: Env,
  userId: string,
  clientId: string,
  now = Date.now(),
) {
  const verifier = randomToken(32);
  const challenge = await computeCodeChallenge(verifier);
  const url = new URL(`${ORIGIN}/oauth/authorize`);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", REDIRECT_URI);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", "token-state");
  const pending = await createPendingOAuthRequest(env, url, now);
  const approved = await approvePendingOAuthRequest(env, pending.id, userId, now);
  return exchangeOAuthToken(
    env,
    ORIGIN,
    {
      grant_type: "authorization_code",
      code: approved.code,
      code_verifier: verifier,
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
    },
    now,
  );
}

function sessionRequest(token: string, url = `${ORIGIN}/profile`): Request {
  return new Request(url, {
    headers: { cookie: `jobot_session=${token}` },
  });
}

function jsonRequest(
  url: string,
  token: string | null,
  body: unknown,
  origin: string | null = ORIGIN,
): Request {
  const headers = new Headers({ "content-type": "application/json" });
  if (origin) {
    headers.set("origin", origin);
  }
  if (token) {
    headers.set("cookie", `jobot_session=${token}`);
  }
  return new Request(url, { method: "POST", headers, body: JSON.stringify(body) });
}

function bearerRequest(url: string, token: string): Request {
  return new Request(url, {
    headers: {
      authorization: `Bearer ${token}`,
      origin: ORIGIN,
    },
  });
}

function bearerJsonRequest(url: string, token: string, body: unknown): Request {
  return new Request(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      origin: ORIGIN,
    },
    body: JSON.stringify(body),
  });
}

async function insertJob(
  env: Env,
  overrides: Partial<typeof jobs.$inferInsert> & { id: string },
): Promise<string> {
  const now = new Date().toISOString();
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
    tagsJson: JSON.stringify(["typescript"]),
    tagsText: "typescript",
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

function count(mock: D1Mock, table: string): number {
  const row = mock.raw
    .prepare(`SELECT COUNT(*) AS count FROM ${table}`)
    .get() as { count: number };
  return Number(row.count);
}

describe("GET /api/oauth/pending-info", () => {
  let mock: D1Mock;
  let env: Env;
  let context: unknown;

  beforeEach(() => {
    mock = createD1Mock();
    ({ env, context } = makeContext(mock));
  });

  afterEach(() => {
    mock.close();
  });

  it("requires a session", async () => {
    const response = await pendingInfoLoader(
      loaderArgs(
        new Request(`${ORIGIN}/api/oauth/pending-info?oauth_request_id=abc`),
        context,
      ),
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("validates the oauth_request_id param", async () => {
    const { token } = await createUser(env);
    const response = await pendingInfoLoader(
      loaderArgs(sessionRequest(token, `${ORIGIN}/api/oauth/pending-info`), context),
    );
    expect(response.status).toBe(400);
    expect((await response.json()) as { error: string }).toMatchObject({
      error: "invalid_request",
    });
  });

  it("returns 404 for an unknown request", async () => {
    const { token } = await createUser(env);
    const response = await pendingInfoLoader(
      loaderArgs(
        sessionRequest(
          token,
          `${ORIGIN}/api/oauth/pending-info?oauth_request_id=unknown-id`,
        ),
        context,
      ),
    );
    expect(response.status).toBe(404);
  });

  it("returns pending request info for a valid id", async () => {
    const { token } = await createUser(env);
    const client = await registerClient(env);
    const pending = await createPendingRequest(env, client.client_id);
    const response = await pendingInfoLoader(
      loaderArgs(
        sessionRequest(
          token,
          `${ORIGIN}/api/oauth/pending-info?oauth_request_id=${encodeURIComponent(
            pending.id,
          )}`,
        ),
        context,
      ),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      ok: boolean;
      client: { name: string };
      request: { clientId: string; scope: string; resource: string };
    };
    expect(body.ok).toBe(true);
    expect(body.client.name).toBe(client.client_name);
    expect(body.request.clientId).toBe(client.client_id);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});

describe("POST /api/oauth/approve atomic flow", () => {
  let mock: D1Mock;
  let env: Env;
  let context: unknown;

  beforeEach(() => {
    mock = createD1Mock();
    ({ env, context } = makeContext(mock));
  });

  afterEach(() => {
    mock.close();
  });

  it("enforces same origin and session", async () => {
    await createUser(env);
    const noOrigin = new Request(`${ORIGIN}/api/oauth/approve`, {
      method: "POST",
      body: JSON.stringify({ action: "approve", oauth_request_id: "x" }),
    });
    expect((await approveRouteAction(actionArgs(noOrigin, context))).status).toBe(
      403,
    );

    const noSession = jsonRequest(
      `${ORIGIN}/api/oauth/approve`,
      null,
      { action: "approve", oauth_request_id: "x" },
    );
    expect((await approveRouteAction(actionArgs(noSession, context))).status).toBe(
      401,
    );
  });

  it("approves and denies atomically", async () => {
    const { token } = await createUser(env);
    const client = await registerClient(env);
    const pending = await createPendingRequest(env, client.client_id);

    const approveResponse = await approveRouteAction(
      actionArgs(
        jsonRequest(
          `${ORIGIN}/api/oauth/approve`,
          token,
          { action: "approve", oauth_request_id: pending.id },
        ),
        context,
      ),
    );
    expect(approveResponse.status).toBe(200);
    const approveBody = (await approveResponse.json()) as {
      ok: boolean;
      redirectTo: string;
    };
    expect(approveBody.ok).toBe(true);
    const redirectUrl = new URL(approveBody.redirectTo);
    expect(redirectUrl.origin).toBe(new URL(REDIRECT_URI).origin);
    expect(redirectUrl.searchParams.get("code")).toMatch(/^jobot_code_/);
    expect(redirectUrl.searchParams.get("state")).toBe("connect-state");
    expect(approveResponse.headers.get("cache-control")).toBe("no-store");

    expect(await getPendingOAuthRequestInfo(env, pending.id)).toBeNull();

    const doubleApprove = await approveRouteAction(
      actionArgs(
        jsonRequest(
          `${ORIGIN}/api/oauth/approve`,
          token,
          { action: "approve", oauth_request_id: pending.id },
        ),
        context,
      ),
    );
    expect(doubleApprove.status).toBe(409);

    const pending2 = await createPendingRequest(env, client.client_id);
    const denyResponse = await approveRouteAction(
      actionArgs(
        jsonRequest(
          `${ORIGIN}/api/oauth/approve`,
          token,
          { action: "deny", oauth_request_id: pending2.id },
        ),
        context,
      ),
    );
    expect(denyResponse.status).toBe(200);
    const denyBody = (await denyResponse.json()) as { ok: boolean; redirectTo: string };
    expect(denyBody.ok).toBe(true);
    expect(new URL(denyBody.redirectTo).searchParams.get("error")).toBe(
      "access_denied",
    );
    expect(await denyPendingOAuthRequest(env, pending2.id)).toBe(false);
  });

  it("rejects unknown requests and invalid payloads", async () => {
    const { token } = await createUser(env);
    const unknown = await approveRouteAction(
      actionArgs(
        jsonRequest(
          `${ORIGIN}/api/oauth/approve`,
          token,
          { action: "approve", oauth_request_id: "missing" },
        ),
        context,
      ),
    );
    expect(unknown.status).toBe(404);

    const bad = await approveRouteAction(
      actionArgs(
        jsonRequest(`${ORIGIN}/api/oauth/approve`, token, { action: "weird" }),
        context,
      ),
    );
    expect(bad.status).toBe(422);
  });
});

describe("GET/POST /api/oauth/connections", () => {
  let mock: D1Mock;
  let env: Env;
  let context: unknown;

  beforeEach(async () => {
    mock = createD1Mock();
    ({ env, context } = makeContext(mock));
  });

  afterEach(() => {
    mock.close();
  });

  it("requires a session to list connections", async () => {
    const response = await connectionsLoader(
      loaderArgs(new Request(`${ORIGIN}/api/oauth/connections`), context),
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("lists and revokes OAuth connections", async () => {
    const created = await createUser(env);
    const { user, token } = created;
    const client = await registerClient(env);
    await mintAccessToken(env, user.id, client.client_id);

    const list = (await connectionsLoader(
      loaderArgs(sessionRequest(token), context),
    )) as Response;
    expect(list.status).toBe(200);
    const connections = ((await list.json()) as { connections: unknown[] }).connections;
    expect(connections).toHaveLength(1);
    expect((connections[0] as { clientName: string }).clientName).toBe(
      client.client_name,
    );
    const tokenId = (connections[0] as { id: string }).id;

    const noOrigin = new Request(`${ORIGIN}/api/oauth/connections`, {
      method: "POST",
      body: JSON.stringify({ tokenId }),
    });
    expect((await connectionsAction(actionArgs(noOrigin, context))).status).toBe(
      403,
    );

    const revoked = await connectionsAction(
      actionArgs(
        jsonRequest(
          `${ORIGIN}/api/oauth/connections`,
          token,
          { tokenId },
        ),
        context,
      ),
    );
    expect(revoked.status).toBe(200);
    expect((await revoked.json()) as { ok: boolean }).toMatchObject({ ok: true });

    const after = (await connectionsLoader(
      loaderArgs(sessionRequest(token), context),
    )) as Response;
    expect(((await after.json()) as { connections: unknown[] }).connections).toHaveLength(
      0,
    );

    const again = await connectionsAction(
      actionArgs(
        jsonRequest(
          `${ORIGIN}/api/oauth/connections`,
          token,
          { tokenId },
        ),
        context,
      ),
    );
    expect((await again.json()) as { ok: boolean }).toMatchObject({ ok: false });

    expect(await revokeUserOAuthConnection(env, user.id, tokenId)).toBe(false);
  });
});

describe("GET/POST /api/mcp-keys", () => {
  let mock: D1Mock;
  let env: Env;
  let context: unknown;

  beforeEach(() => {
    mock = createD1Mock();
    ({ env, context } = makeContext(mock));
  });

  afterEach(() => {
    mock.close();
  });

  it("requires a session and same origin", async () => {
    const list = await mcpKeysLoader(
      loaderArgs(new Request(`${ORIGIN}/api/mcp-keys`), context),
    );
    expect(list.status).toBe(401);
    expect(list.headers.get("cache-control")).toBe("no-store");

    await createUser(env);
    const noOrigin = new Request(`${ORIGIN}/api/mcp-keys`, {
      method: "POST",
      body: JSON.stringify({ action: "create", name: "Key" }),
    });
    expect((await mcpKeysAction(actionArgs(noOrigin, context))).status).toBe(
      403,
    );

    const noSession = jsonRequest(
      `${ORIGIN}/api/mcp-keys`,
      null,
      { action: "create", name: "Key" },
    );
    expect((await mcpKeysAction(actionArgs(noSession, context))).status).toBe(
      401,
    );
  });

  it("creates and revokes API keys, raw key returned once", async () => {
    const { token } = await createUser(env);

    const createdResponse = await mcpKeysAction(
      actionArgs(
        jsonRequest(
          `${ORIGIN}/api/mcp-keys`,
          token,
          { action: "create", name: "My Key" },
        ),
        context,
      ),
    );
    expect(createdResponse.status).toBe(200);
    const key = ((await createdResponse.json()) as { ok: boolean; key: CreatedApiKey })
      .key;
    expect(key.token).toMatch(/^jobot_live_/);
    expect(key.keyPrefix).toBe(key.token.slice(0, "jobot_live_".length + 8));
    expect(createdResponse.headers.get("cache-control")).toBe("no-store");

    const list = (await mcpKeysLoader(
      loaderArgs(sessionRequest(token), context),
    )) as Response;
    const keys = ((await list.json()) as { apiKeys: PublicApiKey[] }).apiKeys;
    expect(keys).toHaveLength(1);
    expect(keys[0].keyPrefix).toBe(key.keyPrefix);
    expect(keys[0].revokedAt).toBeNull();

    const revoked = await mcpKeysAction(
      actionArgs(
        jsonRequest(
          `${ORIGIN}/api/mcp-keys`,
          token,
          { action: "revoke", keyId: key.id },
        ),
        context,
      ),
    );
    expect(revoked.status).toBe(200);
    expect((await revoked.json()) as { ok: boolean }).toMatchObject({ ok: true });

    const after = (await mcpKeysLoader(
      loaderArgs(sessionRequest(token), context),
    )) as Response;
    const afterKeys = ((await after.json()) as { apiKeys: PublicApiKey[] }).apiKeys;
    expect(afterKeys.filter((entry) => entry.revokedAt === null)).toHaveLength(0);
    expect(afterKeys[0]?.revokedAt).toBeTruthy();

    const again = await mcpKeysAction(
      actionArgs(
        jsonRequest(
          `${ORIGIN}/api/mcp-keys`,
          token,
          { action: "revoke", keyId: key.id },
        ),
        context,
      ),
    );
    expect((await again.json()) as { ok: boolean }).toMatchObject({ ok: false });

    const stored = mock.raw
      .prepare("SELECT revoked_at FROM user_api_keys WHERE id = ?")
      .get(key.id) as { revoked_at: string | null };
    expect(stored.revoked_at).toBeTruthy();

    const auth = await authenticateMcpRequest(
      bearerRequest(`${ORIGIN}/api/v1/tools`, key.token),
      env,
    );
    expect(auth).toBeNull();
  });

  it("rejects invalid create payloads", async () => {
    const { token } = await createUser(env);
    const missingName = await mcpKeysAction(
      actionArgs(
        jsonRequest(`${ORIGIN}/api/mcp-keys`, token, { action: "create" }),
        context,
      ),
    );
    expect(missingName.status).toBe(422);

    const missingAction = await mcpKeysAction(
      actionArgs(
        jsonRequest(`${ORIGIN}/api/mcp-keys`, token, { name: "x" }),
        context,
      ),
    );
    expect(missingAction.status).toBe(422);
  });
});

describe("GET/POST /api/v1/tools", () => {
  let mock: D1Mock;
  let env: Env;
  let context: unknown;

  beforeEach(async () => {
    mock = createD1Mock();
    ({ env, context } = makeContext(mock));
    await insertJob(env, { id: "tool-job-1" });
  });

  afterEach(() => {
    mock.close();
  });

  it("lists tools for api keys and sessions", async () => {
    const created = await createUser(env);
    const { user, token } = created;
    const key = await createUserApiKey(env, user.id, "REST Key");

    const byKey = (await toolsLoader(
      loaderArgs(bearerRequest(`${ORIGIN}/api/v1/tools`, key.token), context),
    )) as Response;
    expect(byKey.status).toBe(200);
    expect(((await byKey.json()) as { tools: unknown[] }).tools).toEqual(
      MCP_TOOLS,
    );

    const bySession = (await toolsLoader(
      loaderArgs(sessionRequest(token), context),
    )) as Response;
    expect(bySession.status).toBe(200);

    const unauth = (await toolsLoader(
      loaderArgs(new Request(`${ORIGIN}/api/v1/tools`), context),
    )) as Response;
    expect(unauth.status).toBe(401);

    for (const response of [byKey, bySession, unauth]) {
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("exposes all 18 tool schemas without array types or malformed definitions", async () => {
    const { user } = await createUser(env);
    const key = await createUserApiKey(env, user.id, "Schema Key");
    const response = (await toolsLoader(
      loaderArgs(bearerRequest(`${ORIGIN}/api/v1/tools`, key.token), context),
    )) as Response;
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      tools: Array<{ name: string; inputSchema: Record<string, unknown> }>;
    };
    expect(body.tools.map((tool) => tool.name)).toEqual([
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
    for (const tool of body.tools) {
      expect(tool.inputSchema.type).toBe("object");
      walkSchema(tool.inputSchema, tool.name);
    }
    expect(problems).toEqual([]);
    expect(body.tools).toEqual(MCP_TOOLS);
  });

  it("executes tools directly for api keys and cookie sessions", async () => {
    const created = await createUser(env);
    const { user, token } = created;
    const key = await createUserApiKey(env, user.id, "Exec Key");

    const byKeyResponse = await toolsAction(
      actionArgs(
        bearerJsonRequest(`${ORIGIN}/api/v1/tools`, key.token, {
          name: "search_jobs",
          arguments: {},
        }),
        context,
      ),
    );
    expect(byKeyResponse.status).toBe(200);
    const byKeyBody = (await byKeyResponse.json()) as { jobs: Array<{ id: string }> };
    expect(byKeyBody.jobs.map((job) => job.id)).toEqual(["tool-job-1"]);

    const bySessionResponse = await toolsAction(
      actionArgs(
        jsonRequest(
          `${ORIGIN}/api/v1/tools`,
          token,
          { name: "search_jobs", arguments: {} },
        ),
        context,
      ),
    );
    expect(bySessionResponse.status).toBe(200);
    const bySessionBody = (await bySessionResponse.json()) as {
      jobs: Array<{ id: string }>;
    };
    expect(bySessionBody.jobs.map((job) => job.id)).toEqual(["tool-job-1"]);

    const direct = await executeToolCall(
      "search_jobs",
      {},
      { kind: "api_key", userId: user.id, scopes: ["jobs:read"] },
      env,
    );
    expect((direct as { jobs: Array<{ id: string }> }).jobs.map((j) => j.id)).toEqual([
      "tool-job-1",
    ]);
  });

  it("rejects jobot_oauth_ tokens on /api/v1/*", async () => {
    const { user } = await createUser(env);
    const client = await registerClient(env);
    const tokens = await mintAccessToken(env, user.id, client.client_id);

    const response = await toolsAction(
      actionArgs(
        bearerJsonRequest(`${ORIGIN}/api/v1/tools`, tokens.access_token, {
          name: "search_jobs",
          arguments: {},
        }),
        context,
      ),
    );
    expect(response.status).toBe(401);
    expect((await response.json()) as { error: string }).toMatchObject({
      error: "oauth_tokens_not_allowed",
    });

    const list = (await toolsLoader(
      loaderArgs(bearerRequest(`${ORIGIN}/api/v1/tools`, tokens.access_token), context),
    )) as Response;
    expect(list.status).toBe(401);
  });

  it("returns errors for unknown tools and invalid payloads", async () => {
    const created = await createUser(env);
    const { user, token } = created;
    const key = await createUserApiKey(env, user.id, "Error Key");

    const unknownResponse = await toolsAction(
      actionArgs(
        new Request(`${ORIGIN}/api/v1/tools`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${key.token}`,
            "content-type": "application/json",
            origin: ORIGIN,
          },
          body: JSON.stringify({ name: "no_such_tool", arguments: {} }),
        }),
        context,
      ),
    );
    expect(unknownResponse.status).toBe(400);
    expect((await unknownResponse.json()) as { error: string }).toMatchObject({
      error: "unknown_tool:no_such_tool",
    });

    const invalid = await toolsAction(
      actionArgs(
        new Request(`${ORIGIN}/api/v1/tools`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${key.token}`,
            "content-type": "application/json",
            origin: ORIGIN,
          },
          body: "not-json",
        }),
        context,
      ),
    );
    expect(invalid.status).toBe(400);

    const badPayload = await toolsAction(
      actionArgs(
        jsonRequest(
          `${ORIGIN}/api/v1/tools`,
          token,
          { name: 123 },
        ),
        context,
      ),
    );
    expect(badPayload.status).toBe(422);

    const oversized = await toolsAction(
      actionArgs(
        bearerJsonRequest(`${ORIGIN}/api/v1/tools`, key.token, {
          name: "search_jobs",
          arguments: { q: "x".repeat(260 * 1024) },
        }),
        context,
      ),
    );
    expect(oversized.status).toBe(413);
  });
});

describe("GET/POST /connect", () => {
  let mock: D1Mock;
  let env: Env;
  let context: unknown;

  beforeEach(() => {
    mock = createD1Mock();
    ({ env, context } = makeContext(mock));
  });

  afterEach(() => {
    mock.close();
  });

  it("shows quick connect when signed out without a request", async () => {
    const data = (await connectLoader(
      loaderArgs(new Request(`${CONNECT_URL}`), context),
    )) as { mode: string; mcpUrl: string; signInUrl: string | null };
    expect(data.mode).toBe("quick");
    expect(data.mcpUrl).toBe(`${ORIGIN}/mcp`);
    expect(data.signInUrl).toContain("/auth/google?return_to=");
  });

  it("shows consent prompt with sign-in link when signed out with a request", async () => {
    const client = await registerClient(env);
    const pending = await createPendingRequest(env, client.client_id);
    const path = `/connect?oauth_request_id=${encodeURIComponent(pending.id)}`;
    const url = `${ORIGIN}${path}`;
    const data = (await connectLoader(loaderArgs(new Request(url), context))) as {
      mode: string;
      user: null;
      request: { clientId: string };
      signInUrl: string;
    };
    expect(data.mode).toBe("consent");
    expect(data.user).toBeNull();
    expect(data.request.clientId).toBe(client.client_id);
    expect(data.signInUrl).toContain(`/auth/google?return_to=${encodeURIComponent(path)}`);
  });

  it("shows the consent form when signed in with a request", async () => {
    const created = await createUser(env);
    const { user, token } = created;
    const client = await registerClient(env);
    const pending = await createPendingRequest(env, client.client_id);
    const path = `/connect?oauth_request_id=${encodeURIComponent(pending.id)}`;
    const url = `${ORIGIN}${path}`;
    const data = (await connectLoader(loaderArgs(sessionRequest(token, url), context))) as {
      mode: string;
      user: { name: string };
      request: { clientName: string; redirectUri: string; scope: string };
      redirectOrigin: string;
    };
    expect(data.mode).toBe("consent");
    expect(data.user.name).toBe(user.name);
    expect(data.request.clientName).toBe(client.client_name);
    expect(data.redirectOrigin).toBe(new URL(REDIRECT_URI).origin);
    expect(data.request.scope).toContain("jobs:read");
  });

  it("approves and denies via the connect action", async () => {
    const { token } = await createUser(env);
    const client = await registerClient(env);
    const pending = await createPendingRequest(env, client.client_id);
    const body = new URLSearchParams({
      oauth_request_id: pending.id,
      action: "approve",
    }).toString();

    const approveResponse = await connectAction(
      actionArgs(
        new Request(`${CONNECT_URL}`, {
          method: "POST",
          headers: {
            origin: ORIGIN,
            "content-type": "application/x-www-form-urlencoded",
            cookie: `jobot_session=${token}`,
          },
          body,
        }),
        context,
      ),
    );
    expect(approveResponse.status).toBe(302);
    const location = approveResponse.headers.get("location") ?? "";
    expect(location.startsWith(REDIRECT_URI)).toBe(true);
    expect(new URL(location).searchParams.get("code")).toMatch(/^jobot_code_/);
    expect(await getPendingOAuthRequestInfo(env, pending.id)).toBeNull();

    const pending2 = await createPendingRequest(env, client.client_id);
    const denyBody = new URLSearchParams({
      oauth_request_id: pending2.id,
      action: "deny",
    }).toString();
    const denyResponse = await connectAction(
      actionArgs(
        new Request(`${CONNECT_URL}`, {
          method: "POST",
          headers: {
            origin: ORIGIN,
            "content-type": "application/x-www-form-urlencoded",
            cookie: `jobot_session=${token}`,
          },
          body: denyBody,
        }),
        context,
      ),
    );
    expect(denyResponse.status).toBe(302);
    expect(
      new URL(denyResponse.headers.get("location") ?? "").searchParams.get("error"),
    ).toBe("access_denied");
    expect(await denyPendingOAuthRequest(env, pending2.id)).toBe(false);
  });

  it("redirects to sign-in when signed out and enforces same origin", async () => {
    const client = await registerClient(env);
    const pending = await createPendingRequest(env, client.client_id);
    const path = `/connect?oauth_request_id=${encodeURIComponent(pending.id)}`;
    const url = `${ORIGIN}${path}`;

    const noOrigin = new Request(`${CONNECT_URL}`, {
      method: "POST",
      body: new URLSearchParams({ oauth_request_id: pending.id, action: "approve" }).toString(),
    });
    expect((await connectAction(actionArgs(noOrigin, context))).status).toBe(403);

    const noSession = new Request(url, {
      method: "POST",
      headers: { origin: ORIGIN },
      body: new URLSearchParams({ oauth_request_id: pending.id, action: "approve" }).toString(),
    });
    const redirectResponse = await connectAction(actionArgs(noSession, context));
    expect(redirectResponse.status).toBe(302);
    expect(redirectResponse.headers.get("location")).toContain(
      `/auth/google?return_to=${encodeURIComponent(path)}`,
    );
  });
});

describe("GET/POST /profile MCP connectors", () => {
  let mock: D1Mock;
  let env: Env;
  let context: unknown;

  beforeEach(() => {
    mock = createD1Mock();
    ({ env, context } = makeContext(mock));
  });

  afterEach(() => {
    mock.close();
  });

  it("loads api keys, oauth connections, and mcp url", async () => {
    const { token } = await createUser(env);
    const data = (await profileLoader(
      loaderArgs(sessionRequest(token), context),
    )) as { mcpUrl: string; apiKeys: unknown[]; oauthConnections: unknown[] };
    expect(data.mcpUrl).toBe(`${ORIGIN}/mcp`);
    expect(data.apiKeys).toEqual([]);
    expect(data.oauthConnections).toEqual([]);
  });

  it("creates and revokes MCP API keys", async () => {
    const created = await createUser(env);
    const { user, token } = created;

    const createdKeyResponse = await profileAction(
      actionArgs(
        new Request(`${ORIGIN}/profile`, {
          method: "POST",
          headers: {
            origin: ORIGIN,
            "content-type": "application/x-www-form-urlencoded",
            cookie: `jobot_session=${token}`,
          },
          body: new URLSearchParams({ intent: "create_mcp_key", name: "Route Key" }).toString(),
        }),
        context,
      ),
    );
    expect(createdKeyResponse.status).toBe(200);
    const key = ((await createdKeyResponse.json()) as { ok: boolean; key: CreatedApiKey }).key;
    expect(key.token).toMatch(/^jobot_live_/);

    const data = (await profileLoader(
      loaderArgs(sessionRequest(token), context),
    )) as { apiKeys: Array<{ keyPrefix: string }> };
    expect(data.apiKeys).toHaveLength(1);
    expect(data.apiKeys[0].keyPrefix).toBe(key.keyPrefix);

    const revoked = await profileAction(
      actionArgs(
        new Request(`${ORIGIN}/profile`, {
          method: "POST",
          headers: {
            origin: ORIGIN,
            "content-type": "application/x-www-form-urlencoded",
            cookie: `jobot_session=${token}`,
          },
          body: new URLSearchParams({ intent: "revoke_mcp_key", keyId: key.id }).toString(),
        }),
        context,
      ),
    );
    expect(revoked.status).toBe(302);
    expect((await revokeUserApiKey(env, user.id, key.id))).toBe(false);
    expect(count(mock, "user_api_keys")).toBe(1);
    expect(
      (mock.raw.prepare("SELECT revoked_at FROM user_api_keys WHERE id = ?").get(
        key.id,
      ) as { revoked_at: string | null }).revoked_at,
    ).toBeTruthy();
  });

  it("revokes OAuth connections", async () => {
    const created = await createUser(env);
    const { user, token } = created;
    const client = await registerClient(env);
    const tokens = await mintAccessToken(env, user.id, client.client_id);
    const auth = await authenticateMcpRequest(
      bearerRequest(`${ORIGIN}/mcp`, tokens.access_token),
      env,
    );
    expect(auth).not.toBeNull();

    const connections = await listUserOAuthConnections(env, user.id);
    expect(connections).toHaveLength(1);
    const tokenId = connections[0].id;

    const revoked = await profileAction(
      actionArgs(
        new Request(`${ORIGIN}/profile`, {
          method: "POST",
          headers: {
            origin: ORIGIN,
            "content-type": "application/x-www-form-urlencoded",
            cookie: `jobot_session=${token}`,
          },
          body: new URLSearchParams({
            intent: "revoke_oauth_connection",
            tokenId,
          }).toString(),
        }),
        context,
      ),
    );
    expect(revoked.status).toBe(302);
    expect(await listUserOAuthConnections(env, user.id)).toHaveLength(0);
    expect(
      await authenticateMcpRequest(
        bearerRequest(`${ORIGIN}/mcp`, tokens.access_token),
        env,
      ),
    ).toBeNull();
  });
});

describe("OAuth state handling, iss redirect parameter, and Basic auth token exchange", () => {
  let mock: D1Mock;
  let env: Env;
  let context: unknown;

  beforeEach(() => {
    mock = createD1Mock();
    ({ env, context } = makeContext(mock));
  });

  afterEach(() => {
    mock.close();
  });

  function execContext() {
    return {
      waitUntil: (promise: Promise<unknown>) => {
        void promise.catch(() => {});
      },
      passThroughOnException: () => {},
    } as unknown as ExecutionContext;
  }

  function authorizeUrl(clientId: string, state?: string) {
    const url = new URL(`${ORIGIN}/oauth/authorize`);
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("redirect_uri", REDIRECT_URI);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("code_challenge", "a".repeat(43));
    url.searchParams.set("code_challenge_method", "S256");
    if (state !== undefined) {
      url.searchParams.set("state", state);
    }
    return url;
  }

  it("rejects state longer than 4096 characters", async () => {
    const client = await registerClient(env);
    const response = await handleMcpOrOAuthRequest(
      new Request(authorizeUrl(client.client_id, "x".repeat(5000)).toString()),
      env,
      execContext(),
    );
    expect(response?.status).toBe(400);
    expect((await response?.json()) as { error: string }).toMatchObject({
      error: "invalid_request",
    });
  });

  it("preserves a state longer than 512 chars through authorize and the connect approve redirect", async () => {
    const { token } = await createUser(env);
    const client = await registerClient(env);
    const state = "connect-state-".repeat(100);
    expect(state.length).toBeGreaterThan(512);
    const authorizeResponse = await handleMcpOrOAuthRequest(
      new Request(authorizeUrl(client.client_id, state).toString()),
      env,
      execContext(),
    );
    expect(authorizeResponse?.status).toBe(302);
    const location = authorizeResponse?.headers.get("location") ?? "";
    const requestId = decodeURIComponent(location.split("=")[1] ?? "");
    const info = await getPendingOAuthRequestInfo(env, requestId);
    expect(info?.state).toBe(state);

    const body = new URLSearchParams({
      oauth_request_id: requestId,
      action: "approve",
    }).toString();
    const approveResponse = await connectAction(
      actionArgs(
        new Request(`${CONNECT_URL}`, {
          method: "POST",
          headers: {
            origin: ORIGIN,
            "content-type": "application/x-www-form-urlencoded",
            cookie: `jobot_session=${token}`,
          },
          body,
        }),
        context,
      ),
    );
    expect(approveResponse.status).toBe(302);
    const redirectUrl = new URL(approveResponse.headers.get("location") ?? "");
    expect(redirectUrl.searchParams.get("state")).toBe(state);
    expect(redirectUrl.searchParams.get("iss")).toBe(ORIGIN);
    expect(redirectUrl.searchParams.get("code")).toMatch(/^jobot_code_/);
  });

  it("includes iss in the deny redirect", async () => {
    const { token } = await createUser(env);
    const client = await registerClient(env);
    const pending = await createPendingRequest(env, client.client_id);
    const body = new URLSearchParams({
      oauth_request_id: pending.id,
      action: "deny",
    }).toString();
    const denyResponse = await connectAction(
      actionArgs(
        new Request(`${CONNECT_URL}`, {
          method: "POST",
          headers: {
            origin: ORIGIN,
            "content-type": "application/x-www-form-urlencoded",
            cookie: `jobot_session=${token}`,
          },
          body,
        }),
        context,
      ),
    );
    expect(denyResponse.status).toBe(302);
    const redirectUrl = new URL(denyResponse.headers.get("location") ?? "");
    expect(redirectUrl.searchParams.get("error")).toBe("access_denied");
    expect(redirectUrl.searchParams.get("iss")).toBe(ORIGIN);
    expect(redirectUrl.searchParams.get("state")).toBe("connect-state");
  });

  it("includes iss in the api.oauth.approve redirectTo", async () => {
    const { token } = await createUser(env);
    const client = await registerClient(env);
    const pending = await createPendingRequest(env, client.client_id);
    const response = await approveRouteAction(
      actionArgs(
        jsonRequest(
          `${ORIGIN}/api/oauth/approve`,
          token,
          { action: "approve", oauth_request_id: pending.id },
        ),
        context,
      ),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { redirectTo: string };
    const redirectUrl = new URL(body.redirectTo);
    expect(redirectUrl.searchParams.get("iss")).toBe(ORIGIN);
  });

  it("exchanges an authorization code using Basic auth client_id", async () => {
    const { user } = await createUser(env);
    const client = await registerClient(env);
    const verifier = randomToken(32);
    const challenge = await computeCodeChallenge(verifier);
    const url = new URL(`${ORIGIN}/oauth/authorize`);
    url.searchParams.set("client_id", client.client_id);
    url.searchParams.set("redirect_uri", REDIRECT_URI);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("state", "basic-state");
    const pending = await createPendingOAuthRequest(env, url);
    const approved = await approvePendingOAuthRequest(
      env,
      pending.id,
      user.id,
    );

    const basic = `Basic ${btoa(`${client.client_id}:`)}`;
    const response = await handleMcpOrOAuthRequest(
      new Request(`${ORIGIN}/oauth/token`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          authorization: basic,
        },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: approved.code,
          code_verifier: verifier,
          redirect_uri: REDIRECT_URI,
        }).toString(),
      }),
      env,
      execContext(),
    );
    expect(response?.status).toBe(200);
    const body = (await response?.json()) as { access_token: string };
    expect(body.access_token).toMatch(/^jobot_oauth_/);
  });

  it("rejects a Basic auth client with a non-empty secret", async () => {
    const client = await registerClient(env);
    const bad = `Basic ${btoa(`${client.client_id}:secret`)}`;
    const response = await handleMcpOrOAuthRequest(
      new Request(`${ORIGIN}/oauth/token`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          authorization: bad,
        },
        body: "grant_type=refresh_token&refresh_token=x",
      }),
      env,
      execContext(),
    );
    expect(response?.status).toBe(401);
    expect((await response?.json()) as { error: string }).toMatchObject({
      error: "invalid_client",
    });
  });
});
