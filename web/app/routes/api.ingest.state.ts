import { getActiveJobHashes, getDb } from "../db/queries";
import { verifyIngestAuth } from "../lib/auth";
import type { Route } from "./+types/api.ingest.state";

const NO_STORE = { "cache-control": "no-store" } as const;

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = context.cloudflare.env;

  if (!(await verifyIngestAuth(request, env.INGEST_SECRET))) {
    return Response.json(
      { error: "unauthorized" },
      { status: 401, headers: NO_STORE },
    );
  }

  const hashes = await getActiveJobHashes(getDb(env.DB));

  return Response.json(
    {
      generated_at: new Date().toISOString(),
      count: hashes.length,
      hashes,
    },
    { headers: NO_STORE },
  );
}
