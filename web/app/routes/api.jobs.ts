import { getDb, queryJobs, countJobs } from "../db/queries";
import { parseJobsQuery } from "../lib/validation";
import { EDGE_CACHE_CONTROL, isEdgeCacheableRequest } from "../lib/edgeCache";
import { applyNaturalLanguageQuery } from "../lib/nlQuery";
import { getDefaultCandidateProfile } from "../lib/profiles";
import { loadFeedbackAdjustments } from "../lib/feedback";
import { scoreJobForCandidate, type JobMatchScore } from "../lib/matching";
import { loadUserInterests } from "../lib/interests";
import { getSessionFromRequest } from "../lib/session";
import type { Route } from "./+types/api.jobs";

export async function loader({ request, context }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const countOnly = url.searchParams.get("count_only") === "1";
  const parsedInput = parseJobsQuery(url.searchParams);
  const nlEnabled = parsedInput.nl === true;
  const applied = nlEnabled
    ? applyNaturalLanguageQuery(parsedInput)
    : null;
  const input = applied ? applied.input : parsedInput;
  const parsedQuery = applied ? applied.parsedQuery : undefined;
  const env = context.cloudflare.env;
  const db = getDb(env.DB);

  if (countOnly) {
    const wantsInterests = url.searchParams.get("interests") === "1";
    let interests = undefined;
    if (wantsInterests) {
      const session = await getSessionFromRequest(
        request,
        env,
        context.cloudflare.ctx,
      );
      if (session) {
        interests = await loadUserInterests(env, session.user.id);
      }
    }
    const total = await countJobs(
      db,
      input,
      interests ? { interests } : undefined,
    );
    return Response.json(
      { total },
      {
        headers: {
          "cache-control": wantsInterests
            ? "private, no-store"
            : EDGE_CACHE_CONTROL,
        },
      },
    );
  }

  const result = await queryJobs(db, input);

  let matches: Record<string, JobMatchScore> | undefined;
  let scoredProfileId: string | undefined;
  if (parsedInput.scored === true) {
    const session = await getSessionFromRequest(
      request,
      env,
      context.cloudflare.ctx,
    );
    if (session) {
      const profile = await getDefaultCandidateProfile(env, session.user.id);
      const adjustments = await loadFeedbackAdjustments(env, session.user.id);
      const scoreMap: Record<string, JobMatchScore> = {};
      for (const job of result.jobs) {
        scoreMap[job.id] = scoreJobForCandidate(job, profile, {
          feedbackAdjustments: adjustments,
        });
      }
      matches = scoreMap;
      scoredProfileId = profile.id;
    }
  }

  const cacheControl = matches
    ? "private, no-store"
    : isEdgeCacheableRequest(request)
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
      ...(parsedQuery ? { parsedQuery } : {}),
      ...(matches
        ? { matches, ...(scoredProfileId ? { profileId: scoredProfileId } : {}) }
        : {}),
    },
    { headers: { "cache-control": cacheControl } },
  );
}
