import { getDb, getJobFacets, countJobs } from "../db/queries";
import { parseJobsQuery } from "../lib/validation";
import { EDGE_CACHE_CONTROL, isEdgeCacheableRequest } from "../lib/edgeCache";
import type { Route } from "./+types/api.facets";

export async function loader({ request, context }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const countOnly = url.searchParams.get("count_only") === "1";
  const input = parseJobsQuery(url.searchParams);

  const db = getDb(context.cloudflare.env.DB);

  if (countOnly) {
    const total = await countJobs(db, input);
    return Response.json(
      { total },
      { headers: { "cache-control": EDGE_CACHE_CONTROL } },
    );
  }

  const facets = await getJobFacets(db);

  const cacheControl = isEdgeCacheableRequest(request)
    ? EDGE_CACHE_CONTROL
    : "public, max-age=30";

  return Response.json(
    facets,
    { headers: { "cache-control": cacheControl } },
  );
}