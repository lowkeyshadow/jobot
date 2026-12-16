import { z } from "zod";
import { getSessionFromRequest } from "../lib/session";
import { getPendingOAuthRequestInfo } from "../lib/mcp/oauth";
import type { Route } from "./+types/api.oauth.pending-info";

const NO_STORE = { "cache-control": "no-store" } as const;

const pendingInfoQuerySchema = z.object({
  oauth_request_id: z.string().min(1).max(128),
});

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = context.cloudflare.env;
  const session = await getSessionFromRequest(
    request,
    env,
    context.cloudflare.ctx,
  );
  if (!session) {
    return Response.json(
      { error: "unauthorized" },
      { status: 401, headers: NO_STORE },
    );
  }

  const url = new URL(request.url);
  const parsed = pendingInfoQuerySchema.safeParse(Object.fromEntries(url.searchParams));
  if (!parsed.success) {
    return Response.json(
      { error: "invalid_request" },
      { status: 400, headers: NO_STORE },
    );
  }

  const info = await getPendingOAuthRequestInfo(
    env,
    parsed.data.oauth_request_id,
  );
  if (!info) {
    return Response.json(
      { error: "not_found" },
      { status: 404, headers: NO_STORE },
    );
  }

  const { clientName, ...requestFields } = info;
  return Response.json(
    {
      ok: true,
      client: { name: clientName },
      request: requestFields,
    },
    { headers: NO_STORE },
  );
}
