import { z } from "zod";
import { readBoundedJsonBody } from "../lib/apiHelpers";
import { verifySameOrigin } from "../lib/google-oauth";
import { getSessionFromRequest } from "../lib/session";
import {
  createUserApiKey,
  listUserApiKeys,
  revokeUserApiKey,
  type CreatedApiKey,
} from "../lib/mcp/auth";
import type { Route } from "./+types/api.mcp-keys";

const NO_STORE = { "cache-control": "no-store" } as const;

const mcpKeysBodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create"),
    name: z.string().min(1).max(80),
  }),
  z.object({
    action: z.literal("revoke"),
    keyId: z.string().min(1).max(128),
  }),
]);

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

  const apiKeys = await listUserApiKeys(env, session.user.id);
  return Response.json({ ok: true, apiKeys }, { headers: NO_STORE });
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

  const parsed = mcpKeysBodySchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { error: "invalid_payload" },
      { status: 422, headers: NO_STORE },
    );
  }

  const userId = session.user.id;
  const payload = parsed.data;

  if (payload.action === "create") {
    const key: CreatedApiKey = await createUserApiKey(env, userId, payload.name);
    return Response.json({ ok: true, key }, { headers: NO_STORE });
  }

  const revoked = await revokeUserApiKey(env, userId, payload.keyId);
  return Response.json({ ok: revoked }, { headers: NO_STORE });
}
