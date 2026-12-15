import type { Route } from "./+types/api.health";

const NO_STORE = { "cache-control": "no-store" } as const;

export async function loader({ context }: Route.LoaderArgs) {
  const startedAt = Date.now();

  try {
    const result = await context.cloudflare.env.DB.prepare(
      "SELECT 1 AS ok",
    ).first<{ ok: number }>();

    if (result?.ok !== 1) {
      throw new Error("unexpected database response");
    }

    return Response.json(
      {
        status: "ok",
        db: "up",
        latency_ms: Date.now() - startedAt,
        timestamp: new Date().toISOString(),
      },
      { headers: NO_STORE },
    );
  } catch {
    return Response.json(
      {
        status: "error",
        db: "down",
        latency_ms: Date.now() - startedAt,
        timestamp: new Date().toISOString(),
      },
      { status: 503, headers: NO_STORE },
    );
  }
}
