import { eq } from "drizzle-orm";
import { getDb } from "../db/queries";
import { jobs } from "../db/schema";
import type { Route } from "./+types/api.job-description";

type JobDescriptionEnv = Omit<Env, "R2_PUBLIC_BASE_URL"> & {
  JOB_BUCKET?: R2Bucket;
  JOBS_BUCKET?: R2Bucket;
  R2_PUBLIC_BASE_URL?: string;
};

const DESCRIPTION_KEY_PATTERN = /^jobs\/(?!(?:\.|\.\.)$)(?!.*\.\.)[A-Za-z0-9._-]+$/;
const R2_CACHE_CONTROL = "public, max-age=3600, s-maxage=86400";

export async function loader({ request, context }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const id = url.searchParams.get("id");
  if (!id) {
    return Response.json({ error: "missing_id" }, { status: 400 });
  }

  const env = context.cloudflare.env as JobDescriptionEnv;
  const db = getDb(env.DB);
  const rows = await db
    .select({
      descriptionHtml: jobs.descriptionHtml,
      descriptionKey: jobs.descriptionKey,
    })
    .from(jobs)
    .where(eq(jobs.id, id));
  const row = rows[0];

  if (!row) {
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  if (row.descriptionHtml) {
    return Response.json(
      { id, description_html: row.descriptionHtml },
      { headers: { "cache-control": R2_CACHE_CONTROL } },
    );
  }

  if (!row.descriptionKey || !DESCRIPTION_KEY_PATTERN.test(row.descriptionKey)) {
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  const bucket = env.JOB_BUCKET ?? env.JOBS_BUCKET;
  if (bucket) {
    const object = await bucket.get(row.descriptionKey);
    if (!object) {
      return Response.json({ error: "not_found" }, { status: 404 });
    }
    const html = await object.text();
    return Response.json(
      { id, description_html: html },
      { headers: { "cache-control": R2_CACHE_CONTROL } },
    );
  }

  if (env.R2_PUBLIC_BASE_URL) {
    const objectUrl = `${env.R2_PUBLIC_BASE_URL.replace(/\/+$/, "")}/${row.descriptionKey}`;
    const response = await fetch(objectUrl);
    if (!response.ok) {
      return Response.json({ error: "not_found" }, { status: 404 });
    }
    const html = await response.text();
    return Response.json(
      { id, description_html: html },
      { headers: { "cache-control": R2_CACHE_CONTROL } },
    );
  }

  return Response.json({ error: "not_found" }, { status: 404 });
}
