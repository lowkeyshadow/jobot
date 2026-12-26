import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "../db/queries";
import { oauthPendingRequests } from "../db/schema";
import { readBoundedJsonBody } from "../lib/apiHelpers";
import { verifySameOrigin } from "../lib/google-oauth";
import { getSessionFromRequest } from "../lib/session";
import {
  approvePendingOAuthRequest,
  buildOAuthCallbackRedirect,
  denyPendingOAuthRequest,
  getPendingOAuthRequestInfo,
  type PendingOAuthRequestInfo,
} from "../lib/mcp/oauth";
import type { Route } from "./+types/api.oauth.approve";

const NO_STORE = { "cache-control": "no-store" } as const;

const approveBodySchema = z.object({
  action: z.union([z.literal("approve"), z.literal("deny")]),
  oauth_request_id: z.string().min(1).max(128),
});

function redirectToFor(
  info: PendingOAuthRequestInfo,
  action: "approve" | "deny",
  issuerOrigin: string,
  code?: string,
): string {
  if (action === "approve" && code) {
    return buildOAuthCallbackRedirect(info.redirectUri, issuerOrigin, {
      code,
      state: info.state,
    });
  }
  return buildOAuthCallbackRedirect(info.redirectUri, issuerOrigin, {
    error: "access_denied",
    state: info.state,
  });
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

  const parsed = approveBodySchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { error: "invalid_payload" },
      { status: 422, headers: NO_STORE },
    );
  }

  const { action: intent, oauth_request_id } = parsed.data;
  const info = await getPendingOAuthRequestInfo(env, oauth_request_id);
  if (!info) {
    const existing = await getDb(env.DB)
      .select({
        id: oauthPendingRequests.id,
        consumedAt: oauthPendingRequests.consumedAt,
      })
      .from(oauthPendingRequests)
      .where(eq(oauthPendingRequests.id, oauth_request_id))
      .limit(1);
    if (existing[0]) {
      return Response.json(
        { error: existing[0].consumedAt ? "already_consumed" : "expired" },
        { status: 409, headers: NO_STORE },
      );
    }
    return Response.json(
      { error: "not_found" },
      { status: 404, headers: NO_STORE },
    );
  }

  try {
    if (intent === "approve") {
      const approved = await approvePendingOAuthRequest(
        env,
        oauth_request_id,
        session.user.id,
      );
      return Response.json(
        {
          ok: true,
          redirectTo: redirectToFor(
            info,
            "approve",
            new URL(request.url).origin,
            approved.code,
          ),
        },
        { headers: NO_STORE },
      );
    }
    await denyPendingOAuthRequest(env, oauth_request_id);
    return Response.json(
      {
        ok: true,
        redirectTo: redirectToFor(
          info,
          "deny",
          new URL(request.url).origin,
        ),
      },
      { headers: NO_STORE },
    );
  } catch (error) {
    if (error instanceof Error) {
      return Response.json(
        { error: error.message },
        { status: 409, headers: NO_STORE },
      );
    }
    return Response.json(
      { error: "server_error" },
      { status: 500, headers: NO_STORE },
    );
  }
}
