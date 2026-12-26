import { z } from "zod";
import { readBoundedJsonBody } from "../lib/apiHelpers";
import { verifySameOrigin } from "../lib/google-oauth";
import { getSessionFromRequest } from "../lib/session";
import {
  listUserOAuthConnections,
  revokeUserOAuthConnection,
} from "../lib/mcp/oauth";
import type { Route } from "./+types/api.oauth.connections";

const NO_STORE = { "cache-control": "no-store" } as const;

const revokeBodySchema = z.object({
  tokenId: z.string().min(1).max(128),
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

  const connections = await listUserOAuthConnections(
    env,
    session.user.id,
  );
  return Response.json({ ok: true, connections }, { headers: NO_STORE });
}

export async function action({ request, context }: Route.ActionArgs) {
  const env = context.cloudflare.env;

  if (!verifySameOrigin(request)) {
    return Response.json(
      { error: "invalid_origin" },
      { status: 403, headers: NO_STORE },
    );
  }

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

  const parsedBody = await readBoundedJsonBody(request);
  if (!parsedBody.ok) {
    return Response.json(
      { error: parsedBody.error },
      { status: parsedBody.status, headers: NO_STORE },
    );
  }
  const body = parsedBody.data;

  const parsed = revokeBodySchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { error: "invalid_payload" },
      { status: 422, headers: NO_STORE },
    );
  }

  const revoked = await revokeUserOAuthConnection(
    env,
    session.user.id,
    parsed.data.tokenId,
  );
  return Response.json({ ok: revoked }, { headers: NO_STORE });
}
