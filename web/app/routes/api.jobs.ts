import { getDb, queryJobs } from "../db/queries";
import { parseJobsQuery } from "../lib/validation";
import { EDGE_CACHE_CONTROL, isEdgeCacheableRequest } from "../lib/edgeCache";
import type { Route } from "./+types/api.jobs";

export async function loader({ request, context }: Route.LoaderArgs) {
  const input = parseJobsQuery(new URL(request.url).searchParams);
  const result = await queryJobs(getDb(context.cloudflare.env.DB), input);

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
