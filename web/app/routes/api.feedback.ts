import { isRecord, readBoundedJsonBody } from "../lib/apiHelpers";
import { verifySameOrigin } from "../lib/google-oauth";
import {
  deleteJobFeedback,
  listUserFeedback,
  loadFeedbackAdjustments,
  recordJobFeedback,
} from "../lib/feedback";
import { getSessionFromRequest } from "../lib/session";
import type { Route } from "./+types/api.feedback";

const NO_STORE = { "cache-control": "no-store" } as const;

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
  const [feedback, adjustments] = await Promise.all([
    listUserFeedback(env, session.user.id),
    loadFeedbackAdjustments(env, session.user.id),
  ]);
  return Response.json(
    { ok: true, feedback, adjustments },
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
      const parsedBody = await readBoundedJsonBody(request);
      if (!parsedBody.ok && parsedBody.status === 413) {
        return Response.json(
          { error: parsedBody.error },
          { status: 413, headers: NO_STORE },
        );
      }
      if (parsedBody.ok && isRecord(parsedBody.data)) {
        const candidate =
          parsedBody.data.jobId ??
          parsedBody.data.job_id ??
          parsedBody.data.id;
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
    const deleted = await deleteJobFeedback(env, userId, jobId);
    if (!deleted) {
      return Response.json(
        { error: "not_found" },
        { status: 404, headers: NO_STORE },
      );
    }
    return Response.json({ ok: true, deleted: true }, { headers: NO_STORE });
  }

  const parsedBody = await readBoundedJsonBody(request);
  if (!parsedBody.ok) {
    return Response.json(
      { error: parsedBody.error },
      { status: parsedBody.status, headers: NO_STORE },
    );
  }
  const body = parsedBody.data;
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
    const deleted = await deleteJobFeedback(env, userId, rawJobId.trim());
    if (!deleted) {
      return Response.json(
        { error: "not_found" },
        { status: 404, headers: NO_STORE },
      );
    }
    return Response.json({ ok: true, deleted: true }, { headers: NO_STORE });
  }

  const input = isRecord(body.feedback) ? body.feedback : body;
  const rawJobId = input.jobId ?? input.job_id;
  const rawSignal = input.signal;
  if (typeof rawJobId !== "string" || !rawJobId.trim()) {
    return Response.json(
      { error: "missing_job_id" },
      { status: 400, headers: NO_STORE },
    );
  }
  if (typeof rawSignal !== "string") {
    return Response.json(
      { error: "invalid_feedback_signal" },
      { status: 422, headers: NO_STORE },
    );
  }
  try {
    const feedback = await recordJobFeedback(
      env,
      userId,
      rawJobId.trim(),
      rawSignal,
      input.metadata as Record<string, unknown> | undefined,
    );
    const adjustments = await loadFeedbackAdjustments(env, userId);
    return Response.json(
      { ok: true, feedback, adjustments },
      { headers: NO_STORE },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "feedback_error";
    const status = message === "invalid_feedback_signal" ? 422 : 400;
    return Response.json({ error: message }, { status, headers: NO_STORE });
  }
}
