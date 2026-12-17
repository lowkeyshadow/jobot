import { verifySameOrigin } from "../lib/google-oauth";
import {
  deleteApplication,
  getPipelineCounts,
  listApplications,
  upsertApplication,
} from "../lib/pipeline";
import { getSessionFromRequest } from "../lib/session";
import type { Route } from "./+types/api.pipeline";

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
  const url = new URL(request.url);
  const stage = url.searchParams.get("stage") ?? undefined;
  const [applications, counts] = await Promise.all([
    listApplications(env, session.user.id, { stage }),
    getPipelineCounts(env, session.user.id),
  ]);
  return Response.json(
    { ok: true, applications, counts },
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
    let jobId =
      url.searchParams.get("jobId") ??
      url.searchParams.get("job_id") ??
      url.searchParams.get("id") ??
      "";
    if (!jobId) {
      const body = await readJsonBody(request);
      if (isRecord(body)) {
        const candidate = body.jobId ?? body.job_id ?? body.id;
        if (typeof candidate === "string") {
          jobId = candidate;
        }
      }
    }
    if (!jobId) {
      return Response.json(
        { error: "missing_job_id" },
        { status: 400, headers: NO_STORE },
      );
    }
    const deleted = await deleteApplication(env, userId, jobId);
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

  if (body.action === "delete") {
    const rawJobId = body.jobId ?? body.job_id ?? body.id;
    if (typeof rawJobId !== "string" || !rawJobId.trim()) {
      return Response.json(
        { error: "missing_job_id" },
        { status: 400, headers: NO_STORE },
      );
    }
    const deleted = await deleteApplication(env, userId, rawJobId.trim());
    if (!deleted) {
      return Response.json(
        { error: "not_found" },
        { status: 404, headers: NO_STORE },
      );
    }
    return Response.json({ ok: true, deleted: true }, { headers: NO_STORE });
  }

  try {
    const input = isRecord(body.application) ? body.application : body;
    const application = await upsertApplication(env, userId, input);
    const counts = await getPipelineCounts(env, userId);
    return Response.json(
      { ok: true, application, counts },
      { headers: NO_STORE },
    );
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "pipeline_error";
    const status = message === "job_not_found" ? 404 : 400;
    return Response.json({ error: message }, { status, headers: NO_STORE });
  }
}
