import { createRequestHandler } from "react-router";
import { handleMcpOrOAuthRequest } from "../app/lib/mcp/handler";
import { applySecurityHeaders } from "../app/lib/csp";
import {
  EDGE_CACHE_CONTROL,
  isEdgeCacheableRequest,
  matchEdgeCache,
  putEdgeCache,
} from "../app/lib/edgeCache";

declare module "react-router" {
  export interface AppLoadContext {
    cloudflare: {
      env: Env;
      ctx: ExecutionContext;
    };
  }
}

const requestHandler = createRequestHandler(
  () => import("virtual:react-router/server-build"),
  import.meta.env.MODE,
);

const CLEANUP_BATCH_LIMIT = 50;

export async function cleanupExpiredAuthRows(
  env: Env,
  now: number = Date.now(),
): Promise<void> {
  const nowIso = new Date(now).toISOString();
  try {
    await env.DB.batch([
      env.DB.prepare(
        "DELETE FROM sessions WHERE id IN (SELECT id FROM sessions WHERE expires_at < ? LIMIT ?)",
      ).bind(nowIso, CLEANUP_BATCH_LIMIT),
      env.DB.prepare(
        "DELETE FROM oauth_pending_requests WHERE id IN (SELECT id FROM oauth_pending_requests WHERE expires_at < ? LIMIT ?)",
      ).bind(nowIso, CLEANUP_BATCH_LIMIT),
      env.DB.prepare(
        "DELETE FROM oauth_authorization_codes WHERE code_hash IN (SELECT code_hash FROM oauth_authorization_codes WHERE expires_at < ? LIMIT ?)",
      ).bind(nowIso, CLEANUP_BATCH_LIMIT),
    ]);
  } catch (error) {
    console.error("scheduled: cleanupExpiredAuthRows failed", {
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

async function dispatchScrapeWorkflow(env: Env): Promise<void> {
  const { GITHUB_OWNER, GITHUB_REPO, GITHUB_WORKFLOW, GITHUB_REF } = env;
  const token = env.GITHUB_DISPATCH_TOKEN;

  if (!GITHUB_OWNER || !GITHUB_REPO || !GITHUB_WORKFLOW || !token) {
    console.error("scheduled: missing GitHub workflow_dispatch configuration");
    return;
  }

  const url = `https://api.github.com/repos/${encodeURIComponent(
    GITHUB_OWNER,
  )}/${encodeURIComponent(GITHUB_REPO)}/actions/workflows/${encodeURIComponent(
    GITHUB_WORKFLOW,
  )}/dispatches`;

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "User-Agent": "JobotRadar/1.0",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: JSON.stringify({
        ref: GITHUB_REF || "main",
        inputs: { trigger: "cloudflare-cron" },
      }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) {
      console.error(
        `scheduled: workflow_dispatch failed with status ${response.status}`,
      );
    }
  } catch (error) {
    console.error("scheduled: workflow_dispatch request failed", {
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

async function handleRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
) {
  const mcpResponse = await handleMcpOrOAuthRequest(request, env, ctx);
  if (mcpResponse) {
    return mcpResponse;
  }
  return requestHandler(request, {
    cloudflare: { env, ctx },
  });
}

export default {
  async fetch(request, env, ctx) {
    if (isEdgeCacheableRequest(request)) {
      const cached = await matchEdgeCache(request);
      if (cached) {
        return applySecurityHeaders(cached);
      }
    }
    const response = await handleRequest(request, env, ctx);
    const routeCacheControl = (
      response?.headers.get("cache-control") ?? ""
    ).toLowerCase();
    const isPrivateOrNoStore =
      routeCacheControl.includes("private") ||
      routeCacheControl.includes("no-store");
    if (
      isEdgeCacheableRequest(request) &&
      response &&
      response.status === 200 &&
      !response.headers.has("set-cookie") &&
      !isPrivateOrNoStore
    ) {
      const headers = new Headers(response.headers);
      headers.set("cache-control", EDGE_CACHE_CONTROL);
      const cacheable = applySecurityHeaders(
        new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers,
        }),
      );
      ctx.waitUntil(putEdgeCache(request, cacheable.clone()));
      return cacheable;
    }
    return applySecurityHeaders(response);
  },
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(dispatchScrapeWorkflow(env));
    ctx.waitUntil(cleanupExpiredAuthRows(env));
  },
} satisfies ExportedHandler<Env>;
