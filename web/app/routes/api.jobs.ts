import { getDb, queryJobs, countJobs } from "../db/queries";
import { parseJobsQuery } from "../lib/validation";
import { EDGE_CACHE_CONTROL, isEdgeCacheableRequest } from "../lib/edgeCache";
import type { Route } from "./+types/api.jobs";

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

  const result = await queryJobs(db, input);

  const cacheControl = isEdgeCacheableRequest(request)
    ? EDGE_CACHE_CONTROL
    : "public, max-age=30";

  return Response.json(
    {
      jobs: result.jobs,
      pagination: {
        page: result.page,
        page_size: result.pageSize,
        total: result.total,
        total_pages: result.totalPages,
        has_next: result.hasNext,
        has_prev: result.hasPrev,
      },
    },
    { headers: { "cache-control": cacheControl } },
  );
}
