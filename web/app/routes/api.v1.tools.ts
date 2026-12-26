import { z } from "zod";
import { verifySameOrigin } from "../lib/google-oauth";
import {
  authenticateMcpRequest,
  API_KEY_PREFIX,
  OAUTH_ACCESS_PREFIX,
  type McpAuth,
} from "../lib/mcp/auth";
import { checkRateLimit, extractClientIp } from "../lib/mcp/rateLimit";
import { getSessionFromRequest } from "../lib/session";
import { executeToolCall, MCP_TOOLS } from "../lib/mcp/tools";
import {
  MCP_SCOPES,
  McpError,
} from "../lib/mcp/validation";
import type { Route } from "./+types/api.v1.tools";

const NO_STORE = { "cache-control": "no-store" } as const;
const MAX_TOOLS_BODY_BYTES = 256 * 1024;
const TOOLS_GET_IP_LIMIT = 120;
const TOOLS_GET_USER_LIMIT = 120;
const TOOLS_POST_IP_LIMIT = 180;
const TOOLS_POST_USER_LIMIT = 180;
const TOOLS_RATE_WINDOW_MS = 60 * 1000;
const decoder = new TextDecoder();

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
  return decoder.decode(merged);
}

function rateLimited(retryAfterSeconds: number): Response {
  return Response.json(
    { error: "too_many_requests" },
    {
      status: 429,
      headers: {
        ...NO_STORE,
        "retry-after": String(retryAfterSeconds),
      },
    },
  );
}

const toolsCallSchema = z.object({
  name: z.string().min(1).max(128),
  arguments: z.record(z.string(), z.unknown()).optional(),
});

function sessionAuth(userId: string): McpAuth {
  return {
    kind: "api_key",
    userId,
    scopes: [...MCP_SCOPES],
  };
}

async function authenticateV1(
  request: Request,
  env: Env,
  ctx?: ExecutionContext,
  requireSameOrigin = false,
): Promise<{ auth: McpAuth | null; reason: string | null }> {
  const header = request.headers.get("authorization");
  const token = header ? (header.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? null) : null;

  if (token) {
    if (token.startsWith(OAUTH_ACCESS_PREFIX)) {
      return { auth: null, reason: "oauth_tokens_not_allowed" };
    }
    if (token.startsWith(API_KEY_PREFIX)) {
      const auth = await authenticateMcpRequest(request, env, ctx);
      if (auth) {
        return { auth, reason: null };
      }
      return { auth: null, reason: "invalid_api_key" };
    }
    return { auth: null, reason: "unsupported_token" };
  }

  const session = await getSessionFromRequest(request, env, ctx);
  if (session && (!requireSameOrigin || verifySameOrigin(request))) {
    return { auth: sessionAuth(session.user.id), reason: null };
  }
  return { auth: null, reason: "unauthenticated" };
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const ip = extractClientIp(request);
  const ipLimit = checkRateLimit(
    `v1-tools-get-ip:${ip}`,
    TOOLS_GET_IP_LIMIT,
    TOOLS_RATE_WINDOW_MS,
  );
  if (!ipLimit.allowed) {
    return rateLimited(ipLimit.retryAfterSeconds);
  }

  const env = context.cloudflare.env;
  const { auth } = await authenticateV1(
    request,
    env,
    context.cloudflare.ctx,
  );
  if (!auth) {
    return Response.json(
      { error: "unauthorized" },
      { status: 401, headers: NO_STORE },
    );
  }

  const userLimit = checkRateLimit(
    `v1-tools-get-user:${auth.userId}`,
    TOOLS_GET_USER_LIMIT,
    TOOLS_RATE_WINDOW_MS,
  );
  if (!userLimit.allowed) {
    return rateLimited(userLimit.retryAfterSeconds);
  }

  return Response.json({ tools: MCP_TOOLS }, { headers: NO_STORE });
}

export async function action({ request, context }: Route.ActionArgs) {
  const ip = extractClientIp(request);
  const ipLimit = checkRateLimit(
    `v1-tools-post-ip:${ip}`,
    TOOLS_POST_IP_LIMIT,
    TOOLS_RATE_WINDOW_MS,
  );
  if (!ipLimit.allowed) {
    return rateLimited(ipLimit.retryAfterSeconds);
  }

  const env = context.cloudflare.env;
  const { auth, reason } = await authenticateV1(
    request,
    env,
    context.cloudflare.ctx,
    true,
  );
  if (!auth) {
    return Response.json(
      { error: reason ?? "unauthorized" },
      { status: 401, headers: NO_STORE },
    );
  }

  const userLimit = checkRateLimit(
    `v1-tools-post-user:${auth.userId}`,
    TOOLS_POST_USER_LIMIT,
    TOOLS_RATE_WINDOW_MS,
  );
  if (!userLimit.allowed) {
    return rateLimited(userLimit.retryAfterSeconds);
  }

  const rawBody = await readBodyWithLimit(request, MAX_TOOLS_BODY_BYTES);
  if (rawBody === null) {
    return Response.json(
      { error: "payload_too_large" },
      { status: 413, headers: NO_STORE },
    );
  }

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return Response.json(
      { error: "invalid_json" },
      { status: 400, headers: NO_STORE },
    );
  }

  const parsed = toolsCallSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { error: "invalid_payload" },
      { status: 422, headers: NO_STORE },
    );
  }

  try {
    const result = await executeToolCall(
      parsed.data.name,
      parsed.data.arguments ?? {},
      auth,
      env,
      context.cloudflare.ctx,
    );
    return Response.json(result, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof McpError) {
      return Response.json(
        {
          error: error.message,
          code: error.code,
          resource_type: error.resource_type,
          resource_id: error.resource_id,
          operation: error.operation,
        },
        { status: error.status, headers: NO_STORE },
      );
    }
    return Response.json(
      { error: "internal_error" },
      { status: 500, headers: NO_STORE },
    );
  }
}
