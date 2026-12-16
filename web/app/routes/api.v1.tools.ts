import { z } from "zod";
import { verifySameOrigin } from "../lib/google-oauth";
import {
  authenticateMcpRequest,
  API_KEY_PREFIX,
  OAUTH_ACCESS_PREFIX,
  type McpAuth,
} from "../lib/mcp/auth";
import { getSessionFromRequest } from "../lib/session";
import { executeToolCall, MCP_TOOLS } from "../lib/mcp/tools";
import {
  MCP_SCOPES,
  McpError,
} from "../lib/mcp/validation";
import type { Route } from "./+types/api.v1.tools";

const NO_STORE = { "cache-control": "no-store" } as const;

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
  return Response.json({ tools: MCP_TOOLS }, { headers: NO_STORE });
}

export async function action({ request, context }: Route.ActionArgs) {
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

  let body: unknown;
  try {
    body = await request.json();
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
