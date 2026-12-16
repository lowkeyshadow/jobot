import { createRequestHandler } from "react-router";
import { handleMcpOrOAuthRequest } from "../app/lib/mcp/handler";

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
  });

  if (!response.ok) {
    console.error(
      `scheduled: workflow_dispatch failed with status ${response.status}`,
    );
  }
}

export default {
  async fetch(request, env, ctx) {
    const mcpResponse = await handleMcpOrOAuthRequest(request, env, ctx);
    if (mcpResponse) {
      return mcpResponse;
    }
    return requestHandler(request, {
      cloudflare: { env, ctx },
    });
  },
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(dispatchScrapeWorkflow(env));
  },
} satisfies ExportedHandler<Env>;
