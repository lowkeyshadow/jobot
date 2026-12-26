import { verifySameOrigin } from "../google-oauth";
import {
  authenticateMcpRequest,
  withMcpOAuthChallenge,
  type McpAuth,
} from "./auth";
import {
  buildOAuthCallbackRedirect,
  createPendingOAuthRequest,
  denyPendingOAuthRequest,
  exchangeOAuthToken,
  getAuthorizationServerMetadata,
  getPendingOAuthRequestInfo,
  getProtectedResourceMetadata,
  registerOAuthClient,
  requireBasicAuthCredentials,
} from "./oauth";
import { checkRateLimit, extractClientIp, type RateLimitResult } from "./rateLimit";
import { executeToolCall, getMcpPrompt, MCP_PROMPTS, MCP_TOOLS } from "./tools";
import { McpError } from "./validation";

const MCP_PROTOCOL_VERSION = "2025-03-26";
const MCP_CSP = "default-src 'none'; connect-src 'self'";
const MAX_MCP_BODY_BYTES = 256 * 1024;
const MAX_DENY_BODY_BYTES = 16 * 1024;
const MAX_BATCH_SIZE = 10;
const REGISTER_LIMIT = 20;
const REGISTER_WINDOW_MS = 60 * 60 * 1000;
const AUTHORIZE_LIMIT = 60;
const AUTHORIZE_WINDOW_MS = 60 * 1000;
const TOKEN_LIMIT = 60;
const TOKEN_WINDOW_MS = 60 * 1000;
const MCP_PREAUTH_LIMIT = 240;
const MCP_GET_LIMIT = 60;
const MCP_POST_LIMIT = 180;
const MCP_WINDOW_MS = 60 * 1000;
const bodyDecoder = new TextDecoder();

async function readBodyWithLimit(
  request: Request,
  maxBytes: number,
): Promise<string | null> {
  const contentLength = request.headers.get("content-length");
  if (contentLength) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return null;
    }
  }
  if (!request.body) {
    const text = await request.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      return null;
    }
    return text;
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bodyDecoder.decode(merged);
}

function noCorsJsonResponse(
  payload: unknown,
  status: number,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...extraHeaders,
    },
  });
}

function withCors(init?: HeadersInit): Headers {
  const headers = new Headers(init);
  headers.set("access-control-allow-origin", "*");
  headers.set("access-control-allow-methods", "GET, POST, OPTIONS");
  headers.set(
    "access-control-allow-headers",
    "authorization, content-type, accept, mcp-protocol-version, mcp-session-id",
  );
  headers.set("access-control-expose-headers", "WWW-Authenticate");
  return headers;
}

function jsonResponse(
  payload: unknown,
  status: number,
  extraHeaders: Record<string, string> = {},
): Response {
  const headers = withCors({
    "content-type": "application/json; charset=utf-8",
    ...extraHeaders,
  });
  return new Response(JSON.stringify(payload), { status, headers });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rateLimitedResponse(
  result: RateLimitResult,
  rpcId?: string | number | null,
): Response {
  const headers: Record<string, string> = {
    "cache-control": "no-store",
    "retry-after": String(result.retryAfterSeconds),
  };
  if (rpcId !== undefined) {
    return jsonResponse(
      {
        jsonrpc: "2.0",
        id: rpcId,
        error: { code: -32000, message: "rate_limited" },
      },
      429,
      headers,
    );
  }
  return jsonResponse({ error: "too_many_requests" }, 429, headers);
}

function oauthErrorResponse(error: McpError): Response {
  return jsonResponse(
    {
      error: error.message,
      error_description: error.message,
    },
    error.status,
    { "cache-control": "no-store" },
  );
}

function rpcError(
  id: string | number | null,
  code: number,
  message: string,
  data?: Record<string, unknown>,
): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id,
    error: data ? { code, message, data } : { code, message },
  };
}

function rpcResult(
  id: string | number | null,
  result: unknown,
): Record<string, unknown> {
  return { jsonrpc: "2.0", id, result };
}

function acceptedEmpty(): Response {
  return new Response(null, {
    status: 202,
    headers: withCors({
      "cache-control": "no-store",
      "content-security-policy": MCP_CSP,
    }),
  });
}

function methodNotAllowedResponse(allow: string): Response {
  return new Response(null, {
    status: 405,
    headers: withCors({
      "cache-control": "no-store",
      allow,
    }),
  });
}

function createSseEndpointResponse(request: Request): Response {
  const encoder = new TextEncoder();
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();

  void writer
    .write(encoder.encode("event: endpoint\ndata: /mcp\n\n"))
    .catch(() => {});

  const close = () => {
    void writer.close().catch(() => {});
  };
  if (request.signal.aborted) {
    close();
  } else {
    request.signal.addEventListener("abort", close, { once: true });
  }

  const headers = withCors({
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-store",
    connection: "keep-alive",
    "x-accel-buffering": "no",
    "content-security-policy": MCP_CSP,
  });
  return new Response(readable, { status: 200, headers });
}

function sseMessageResponse(message: unknown): Response {
  const headers = withCors({
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-store",
    "content-security-policy": MCP_CSP,
  });
  return new Response(`event: message\ndata: ${JSON.stringify(message)}\n\n`, {
    status: 200,
    headers,
  });
}

async function handleJsonRpc(
  message: Record<string, unknown>,
  auth: McpAuth,
  env: Env,
  ctx: ExecutionContext,
): Promise<Record<string, unknown> | null> {
  const id =
    typeof message.id === "string" || typeof message.id === "number"
      ? message.id
      : null;
  const method =
    typeof message.method === "string" ? message.method : "";

  if (!method) {
    return rpcError(id, -32600, "Invalid Request");
  }

  if (method.startsWith("notifications/")) {
    return null;
  }

  if (!("id" in message)) {
    return null;
  }

  const params = isRecord(message.params) ? message.params : {};

  try {
    switch (method) {
      case "initialize":
        return rpcResult(id, {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: true },
            prompts: { listChanged: false },
          },
          serverInfo: { name: "jobot-mcp", version: "1.1.0" },
          instructions:
            "Jobot exposes job search, personalized recommendations, radars, and saved/hidden job controls.",
        });
      case "ping":
        return rpcResult(id, {});
      case "tools/list":
        return rpcResult(id, { tools: MCP_TOOLS });
      case "prompts/list":
        return rpcResult(id, { prompts: MCP_PROMPTS });
      case "prompts/get": {
        const name = typeof params.name === "string" ? params.name : "";
        if (!name) {
          throw new McpError(-32602, "prompt name is required", {
            operation: "prompts/get",
          });
        }
        const args = isRecord(params.arguments) ? params.arguments : {};
        const prompt = getMcpPrompt(name, args);
        if (!prompt) {
          throw new McpError(-32602, `unknown_prompt:${name}`, {
            operation: "prompts/get",
            resource_type: "prompt",
            resource_id: name.slice(0, 128),
          });
        }
        return rpcResult(id, prompt);
      }
      case "tools/call": {
        const name = typeof params.name === "string" ? params.name : "";
        if (!name) {
          throw new McpError(-32602, "tool name is required", {
            operation: "tools/call",
          });
        }
        const args = isRecord(params.arguments) ? params.arguments : {};
        const result = await executeToolCall(name, args, auth, env, ctx);
        return rpcResult(id, {
          content: [{ type: "text", text: JSON.stringify(result) }],
          structuredContent: result,
          isError: false,
        });
      }
      default:
        return rpcError(id, -32601, `Method not found: ${method}`);
    }
  } catch (error) {
    if (error instanceof McpError) {
      const data: Record<string, unknown> = {};
      if (error.resource_type) {
        data.resource_type = error.resource_type;
      }
      if (error.resource_id) {
        data.resource_id = error.resource_id;
      }
      if (error.operation) {
        data.operation = error.operation;
      }
      data.retryable = error.retryable;
      return rpcError(
        id,
        error.code,
        error.message,
        Object.keys(data).length > 0 ? data : undefined,
      );
    }
    return rpcError(id, -32603, "Internal error");
  }
}

async function parseTokenParams(
  request: Request,
): Promise<URLSearchParams | Record<string, string>> {
  const text = await request.text();
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.toLowerCase().includes("application/json")) {
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed)) {
      throw new McpError(-32602, "invalid_request", { status: 400 });
    }
    const record: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string") {
        record[key] = value;
      } else if (typeof value === "number" || typeof value === "boolean") {
        record[key] = String(value);
      }
    }
    return record;
  }
  return new URLSearchParams(text);
}

async function readDenyRequestId(request: Request): Promise<string | null> {
  const url = new URL(request.url);
  const queryId =
    url.searchParams.get("id") ?? url.searchParams.get("oauth_request_id");
  if (queryId) {
    return queryId.trim();
  }
  const text = await readBodyWithLimit(request, MAX_DENY_BODY_BYTES);
  if (text === null) {
    return null;
  }
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.toLowerCase().includes("application/json")) {
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed)) {
      return "";
    }
    const id = parsed.id ?? parsed.oauth_request_id;
    return typeof id === "string" ? id.trim() : "";
  }
  const form = new URLSearchParams(text);
  return (form.get("id") ?? form.get("oauth_request_id") ?? "").trim();
}

export async function handleMcpOrOAuthRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response | null> {
  const url = new URL(request.url);
  const pathname = url.pathname;

  const isProtectedResourceMetadata =
    pathname === "/.well-known/oauth-protected-resource" ||
    pathname === "/.well-known/oauth-protected-resource/mcp";
  const isAuthorizationServerMetadata =
    pathname === "/.well-known/oauth-authorization-server";
  const isMcpPath =
    pathname === "/mcp" ||
    pathname === "/mcp/sse" ||
    pathname === "/mcp/message";
  const isOAuthPath =
    pathname === "/oauth/register" ||
    pathname === "/oauth/authorize" ||
    pathname === "/oauth/deny" ||
    pathname === "/oauth/token";

  if (
    !isProtectedResourceMetadata &&
    !isAuthorizationServerMetadata &&
    !isMcpPath &&
    !isOAuthPath
  ) {
    return null;
  }

  if (request.method === "OPTIONS") {
    if (pathname === "/oauth/authorize" || pathname === "/oauth/deny") {
      return new Response(null, {
        status: 204,
        headers: { "cache-control": "no-store" },
      });
    }
    return new Response(null, {
      status: 204,
      headers: withCors({ "access-control-max-age": "86400" }),
    });
  }

  if (isProtectedResourceMetadata) {
    if (request.method !== "GET") {
      return jsonResponse({ error: "method_not_allowed" }, 405);
    }
    return jsonResponse(getProtectedResourceMetadata(url.origin), 200, {
      "cache-control": "public, max-age=3600",
    });
  }

  if (isAuthorizationServerMetadata) {
    if (request.method !== "GET") {
      return jsonResponse({ error: "method_not_allowed" }, 405);
    }
    return jsonResponse(getAuthorizationServerMetadata(url.origin), 200, {
      "cache-control": "public, max-age=3600",
    });
  }

  if (pathname === "/oauth/register") {
    if (request.method !== "POST") {
      return jsonResponse({ error: "method_not_allowed" }, 405);
    }
    const limit = checkRateLimit(
      `oauth-register:${extractClientIp(request)}`,
      REGISTER_LIMIT,
      REGISTER_WINDOW_MS,
    );
    if (!limit.allowed) {
      return rateLimitedResponse(limit);
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return jsonResponse(
        { error: "invalid_client_metadata" },
        400,
        { "cache-control": "no-store" },
      );
    }

    try {
      const client = await registerOAuthClient(env, body);
      return jsonResponse(client, 201, { "cache-control": "no-store" });
    } catch (error) {
      if (error instanceof McpError) {
        return oauthErrorResponse(error);
      }
      return jsonResponse({ error: "server_error" }, 500, {
        "cache-control": "no-store",
      });
    }
  }

  if (pathname === "/oauth/authorize") {
    if (request.method !== "GET") {
      return noCorsJsonResponse(
        { error: "method_not_allowed" },
        405,
        { "cache-control": "no-store", allow: "GET" },
      );
    }
    const limit = checkRateLimit(
      `oauth-authorize:${extractClientIp(request)}`,
      AUTHORIZE_LIMIT,
      AUTHORIZE_WINDOW_MS,
    );
    if (!limit.allowed) {
      return noCorsJsonResponse({ error: "too_many_requests" }, 429, {
        "cache-control": "no-store",
        "retry-after": String(limit.retryAfterSeconds),
      });
    }
    try {
      const pending = await createPendingOAuthRequest(env, url);
      const location = `/connect?oauth_request_id=${encodeURIComponent(
        pending.id,
      )}`;
      return new Response(null, {
        status: 302,
        headers: {
          location,
          "cache-control": "no-store",
        },
      });
    } catch (error) {
      if (error instanceof McpError) {
        return noCorsJsonResponse(
          {
            error: error.message,
            error_description: error.message,
          },
          error.status,
          { "cache-control": "no-store" },
        );
      }
      return noCorsJsonResponse({ error: "server_error" }, 500, {
        "cache-control": "no-store",
      });
    }
  }

  if (pathname === "/oauth/deny") {
    if (request.method !== "POST") {
      return noCorsJsonResponse(
        { error: "method_not_allowed" },
        405,
        { "cache-control": "no-store", allow: "POST" },
      );
    }
    if (!verifySameOrigin(request)) {
      return noCorsJsonResponse(
        { error: "forbidden" },
        403,
        { "cache-control": "no-store" },
      );
    }
    let id: string | null;
    try {
      id = await readDenyRequestId(request);
    } catch {
      return noCorsJsonResponse({ error: "invalid_request" }, 400, {
        "cache-control": "no-store",
      });
    }
    if (id === null) {
      return noCorsJsonResponse({ error: "payload_too_large" }, 413, {
        "cache-control": "no-store",
      });
    }
    if (!id) {
      return noCorsJsonResponse({ error: "invalid_request" }, 400, {
        "cache-control": "no-store",
      });
    }
    const info = await getPendingOAuthRequestInfo(env, id);
    if (!info) {
      return noCorsJsonResponse({ error: "invalid_request" }, 400, {
        "cache-control": "no-store",
      });
    }
    await denyPendingOAuthRequest(env, id);
    const redirect = buildOAuthCallbackRedirect(info.redirectUri, url.origin, {
      error: "access_denied",
      state: info.state,
    });
    return new Response(null, {
      status: 302,
      headers: {
        location: redirect,
        "cache-control": "no-store",
      },
    });
  }

  if (pathname === "/oauth/token") {
    if (request.method !== "POST") {
      return jsonResponse({ error: "method_not_allowed" }, 405);
    }
    const limit = checkRateLimit(
      `oauth-token:${extractClientIp(request)}`,
      TOKEN_LIMIT,
      TOKEN_WINDOW_MS,
    );
    if (!limit.allowed) {
      return rateLimitedResponse(limit);
    }

    try {
      const params = await parseTokenParams(request);
      const basicCredentials = requireBasicAuthCredentials(
        request.headers.get("authorization"),
      );
      let basicClientId: string | undefined;
      if (basicCredentials) {
        if (basicCredentials.clientId) {
          basicClientId = basicCredentials.clientId;
        }
      }
      const token = await exchangeOAuthToken(
        env,
        url.origin,
        params,
        basicClientId,
      );
      return jsonResponse(token, 200, { "cache-control": "no-store" });
    } catch (error) {
      if (error instanceof McpError) {
        return oauthErrorResponse(error);
      }
      return jsonResponse({ error: "invalid_request" }, 400, {
        "cache-control": "no-store",
      });
    }
  }

  if (isMcpPath && request.method === "GET") {
    if (pathname === "/mcp/message") {
      return jsonResponse({ error: "method_not_allowed" }, 405, {
        "cache-control": "no-store",
      });
    }
    const clientIp = extractClientIp(request);
    const preAuthLimit = checkRateLimit(
      `mcp-preauth:${clientIp}`,
      MCP_PREAUTH_LIMIT,
      MCP_WINDOW_MS,
    );
    if (!preAuthLimit.allowed) {
      return rateLimitedResponse(preAuthLimit);
    }
    const auth = await authenticateMcpRequest(request, env, ctx);
    if (!auth) {
      return withMcpOAuthChallenge(request);
    }
    const limit = checkRateLimit(
      `mcp-get:${auth.userId}:${clientIp}`,
      MCP_GET_LIMIT,
      MCP_WINDOW_MS,
    );
    if (!limit.allowed) {
      return rateLimitedResponse(limit);
    }
    if (pathname === "/mcp") {
      return methodNotAllowedResponse("POST, OPTIONS");
    }
    return createSseEndpointResponse(request);
  }

  if (isMcpPath && request.method === "POST") {
    const clientIp = extractClientIp(request);
    const preAuthLimit = checkRateLimit(
      `mcp-preauth:${clientIp}`,
      MCP_PREAUTH_LIMIT,
      MCP_WINDOW_MS,
    );
    if (!preAuthLimit.allowed) {
      return rateLimitedResponse(preAuthLimit, null);
    }

    const bodyText = await readBodyWithLimit(request, MAX_MCP_BODY_BYTES);
    if (bodyText === null) {
      return jsonResponse(rpcError(null, -32600, "payload_too_large"), 413, {
        "cache-control": "no-store",
        "content-security-policy": MCP_CSP,
      });
    }

    let parsed: unknown = null;
    let parseError = false;
    if (bodyText.trim()) {
      try {
        parsed = JSON.parse(bodyText);
      } catch {
        parseError = true;
      }
    }
    const rpcId =
      isRecord(parsed) &&
      (typeof parsed.id === "string" || typeof parsed.id === "number")
        ? parsed.id
        : null;

    const auth = await authenticateMcpRequest(request, env, ctx);
    if (!auth) {
      return withMcpOAuthChallenge(request, { jsonRpc: true, id: rpcId });
    }

    const postRateKey = `mcp-post:${auth.userId}:${clientIp}`;
    const limit = checkRateLimit(postRateKey, MCP_POST_LIMIT, MCP_WINDOW_MS);
    if (!limit.allowed) {
      return rateLimitedResponse(limit, rpcId);
    }

    if (parseError) {
      return jsonResponse(rpcError(null, -32700, "Parse error"), 200, {
        "cache-control": "no-store",
        "content-security-policy": MCP_CSP,
      });
    }

    if (Array.isArray(parsed)) {
      if (parsed.length === 0) {
        return jsonResponse(rpcError(null, -32600, "Invalid Request"), 200, {
          "cache-control": "no-store",
          "content-security-policy": MCP_CSP,
        });
      }
      if (parsed.length > MAX_BATCH_SIZE) {
        return jsonResponse(
          rpcError(null, -32600, `Batch size exceeds maximum of ${MAX_BATCH_SIZE}`),
          200,
          {
            "cache-control": "no-store",
            "content-security-policy": MCP_CSP,
          },
        );
      }
      for (let index = 1; index < parsed.length; index += 1) {
        const batchLimit = checkRateLimit(
          postRateKey,
          MCP_POST_LIMIT,
          MCP_WINDOW_MS,
        );
        if (!batchLimit.allowed) {
          return rateLimitedResponse(batchLimit, null);
        }
      }
      const responses: Record<string, unknown>[] = [];
      for (const item of parsed) {
        if (!isRecord(item)) {
          responses.push(rpcError(null, -32600, "Invalid Request"));
          continue;
        }
        const itemResponse = await handleJsonRpc(item, auth, env, ctx);
        if (itemResponse !== null) {
          responses.push(itemResponse);
        }
      }
      if (responses.length === 0) {
        return acceptedEmpty();
      }
      return jsonResponse(responses, 200, {
        "cache-control": "no-store",
        "content-security-policy": MCP_CSP,
      });
    }

    if (!isRecord(parsed)) {
      return jsonResponse(rpcError(rpcId, -32600, "Invalid Request"), 200, {
        "cache-control": "no-store",
        "content-security-policy": MCP_CSP,
      });
    }

    const response = await handleJsonRpc(parsed, auth, env, ctx);
    if (response === null) {
      return acceptedEmpty();
    }

    const accept = request.headers.get("accept") ?? "";
    if (accept.includes("text/event-stream")) {
      return sseMessageResponse(response);
    }
    return jsonResponse(response, 200, {
      "cache-control": "no-store",
      "content-security-policy": MCP_CSP,
    });
  }

  return jsonResponse({ error: "method_not_allowed" }, 405);
}
