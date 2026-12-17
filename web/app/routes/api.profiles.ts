import { verifySameOrigin } from "../lib/google-oauth";
import {
  deleteCandidateProfile,
  getDefaultCandidateProfile,
  listCandidateProfiles,
  setDefaultCandidateProfile,
  upsertCandidateProfile,
} from "../lib/profiles";
import { getSessionFromRequest } from "../lib/session";
import type { Route } from "./+types/api.profiles";

const NO_STORE = { "cache-control": "no-store" } as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readJsonBody(request: Request): Promise<unknown | null> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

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
  const profiles = await listCandidateProfiles(env, session.user.id);
  const defaultProfile = await getDefaultCandidateProfile(env, session.user.id);
  return Response.json(
    {
      ok: true,
      profiles,
      defaultProfileId: defaultProfile.id,
      defaultProfile,
    },
    { headers: NO_STORE },
  );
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
  const userId = session.user.id;

  if (request.method === "DELETE") {
    const url = new URL(request.url);
    let profileId =
      url.searchParams.get("profileId") ??
      url.searchParams.get("profile_id") ??
      url.searchParams.get("id") ??
      "";
    if (!profileId) {
      const body = await readJsonBody(request);
      if (isRecord(body)) {
        const candidate = body.profileId ?? body.profile_id ?? body.id;
        if (typeof candidate === "string") {
          profileId = candidate;
        }
      }
    }
    if (!profileId) {
      return Response.json(
        { error: "missing_profile_id" },
        { status: 400, headers: NO_STORE },
      );
    }
    const deleted = await deleteCandidateProfile(env, userId, profileId);
    if (!deleted) {
      return Response.json(
        { error: "not_found" },
        { status: 404, headers: NO_STORE },
      );
    }
    return Response.json({ ok: true, deleted: true }, { headers: NO_STORE });
  }

  const body = await readJsonBody(request);
  if (!isRecord(body)) {
    return Response.json(
      { error: "invalid_json" },
      { status: 400, headers: NO_STORE },
    );
  }

  try {
    if (body.action === "delete") {
      const rawId = body.profileId ?? body.profile_id ?? body.id;
      if (typeof rawId !== "string" || !rawId.trim()) {
        return Response.json(
          { error: "missing_profile_id" },
          { status: 400, headers: NO_STORE },
        );
      }
      const deleted = await deleteCandidateProfile(env, userId, rawId.trim());
      if (!deleted) {
        return Response.json(
          { error: "not_found" },
          { status: 404, headers: NO_STORE },
        );
      }
      return Response.json({ ok: true, deleted: true }, { headers: NO_STORE });
    }

    if (body.action === "set_default") {
      const rawId = body.profileId ?? body.profile_id ?? body.id;
      if (typeof rawId !== "string" || !rawId.trim()) {
        return Response.json(
          { error: "missing_profile_id" },
          { status: 400, headers: NO_STORE },
        );
      }
      const profile = await setDefaultCandidateProfile(
        env,
        userId,
        rawId.trim(),
      );
      if (!profile) {
        return Response.json(
          { error: "not_found" },
          { status: 404, headers: NO_STORE },
        );
      }
      return Response.json({ ok: true, profile }, { headers: NO_STORE });
    }

    const input = isRecord(body.profile) ? body.profile : body;
    const profile = await upsertCandidateProfile(env, userId, input);
    return Response.json({ ok: true, profile }, { headers: NO_STORE });
  } catch (error) {
    const message = error instanceof Error ? error.message : "profile_error";
    if (message === "profile_limit_reached") {
      return Response.json(
        { error: message },
        { status: 409, headers: NO_STORE },
      );
    }
    return Response.json(
      { error: message },
      { status: 400, headers: NO_STORE },
    );
  }
}
