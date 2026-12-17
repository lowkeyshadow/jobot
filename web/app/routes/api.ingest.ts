import { applyIngestBatch, getDb } from "../db/queries";
import { verifyIngestAuth } from "../lib/auth";
import { ingestPayloadSchema } from "../lib/validation";
import { purgeEdgeCache } from "../lib/edgeCache";
import type { Route } from "./+types/api.ingest";

const NO_STORE = { "cache-control": "no-store" } as const;

export function loader() {
  return Response.json(
    { error: "method_not_allowed" },
    { status: 405, headers: { ...NO_STORE, allow: "POST" } },
  );
}

export async function action({ request, context }: Route.ActionArgs) {
  const env = context.cloudflare.env;

  if (!(await verifyIngestAuth(request, env.INGEST_SECRET))) {
    return Response.json(
      { error: "unauthorized" },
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

  const parsed = ingestPayloadSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      {
        error: "invalid_payload",
        issues: parsed.error.issues.slice(0, 10).map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      },
      { status: 422, headers: NO_STORE },
    );
  }

  try {
    const result = await applyIngestBatch(getDb(env.DB), parsed.data);
    const ctx = context.cloudflare.ctx;
    ctx.waitUntil(purgeEdgeCache(["/", "/api/jobs", "/api/facets"]));

    return Response.json(
      { ok: true, ...result },
      { headers: NO_STORE },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("ingest_failed", {
      message,
      jobs: parsed.data.jobs.length,
      expireIds: parsed.data.expire_ids.length,
      sourceStats: parsed.data.source_stats.length,
    });
    return Response.json(
      { error: "ingest_failed", message: message.slice(0, 500) },
      { status: 500, headers: NO_STORE },
    );
  }
}
