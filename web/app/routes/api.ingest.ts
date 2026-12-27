import { applyIngestBatch, getDb } from "../db/queries";
import { verifyIngestAuth } from "../lib/auth";
import { ingestPayloadSchema } from "../lib/validation";
import { purgeEdgeCache } from "../lib/edgeCache";
import type { Route } from "./+types/api.ingest";

const NO_STORE = { "cache-control": "no-store" } as const;
const MAX_INGEST_BODY_BYTES = 5 * 1024 * 1024;
const decoder = new TextDecoder();

async function readBodyWithLimit(
  request: Request,
  maxBytes: number,
): Promise<string | null> {
  const contentLength = request.headers.get("content-length");
  if (contentLength) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return null;
    }
  }
  if (!request.body) {
    const text = await request.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      return null;
    }
    return text;
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return decoder.decode(merged);
}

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

  const rawBody = await readBodyWithLimit(request, MAX_INGEST_BODY_BYTES);
  if (rawBody === null) {
    return Response.json(
      { error: "payload_too_large" },
      { status: 413, headers: NO_STORE },
    );
  }

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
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
    if (
      parsed.data.jobs.length > 0 ||
      parsed.data.expire_ids.length > 0 ||
      parsed.data.facet_snapshot
    ) {
      ctx.waitUntil(
        purgeEdgeCache(["/", "/api/jobs", "/api/job-description", "/api/facets"]),
      );
    }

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
      { error: "ingest_failed" },
      { status: 500, headers: NO_STORE },
    );
  }
}
