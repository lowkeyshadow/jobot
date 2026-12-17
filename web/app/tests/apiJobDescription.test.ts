import { afterEach, describe, expect, it, vi } from "vitest";
import { loader } from "../routes/api.job-description";
import { createD1Mock, type D1Mock } from "./d1Mock";

function insertJob(
  mock: D1Mock,
  id: string,
  overrides: Record<string, unknown>,
): void {
  mock.raw
    .prepare(
      `INSERT INTO jobs (
        id, content_hash, source, company, title, apply_url,
        description_html, description_key,
        posted_at, first_seen_at, last_seen_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      `hash-${id}`,
      "greenhouse",
      "Acme",
      "Backend Engineer",
      `https://example.com/apply/${id}`,
      (overrides.description_html as string) ?? "",
      (overrides.description_key as string) ?? "",
      "2026-12-01T00:00:00.000Z",
      "2026-12-01T00:00:00.000Z",
      "2026-12-01T00:00:00.000Z",
    );
}

function makeLoaderArgs(request: Request, env: unknown) {
  return {
    request,
    context: {
      cloudflare: {
        env,
        ctx: {
          waitUntil: () => {},
          passThroughOnException: () => {},
        },
      },
    },
  };
}

describe("api/job-description route", () => {
  let mock: D1Mock | null = null;

  afterEach(() => {
    mock?.close();
    mock = null;
    vi.unstubAllGlobals();
  });

  it("returns 400 when id is missing", async () => {
    mock = createD1Mock();
    const response = await loader(
      makeLoaderArgs(
        new Request("https://jobot.example/api/job-description"),
        { DB: mock.d1 },
      ) as never,
    );
    expect(response.status).toBe(400);
  });

  it("returns 404 when the job does not exist", async () => {
    mock = createD1Mock();
    const response = await loader(
      makeLoaderArgs(
        new Request("https://jobot.example/api/job-description?id=missing"),
        { DB: mock.d1 },
      ) as never,
    );
    expect(response.status).toBe(404);
  });

  it("returns the stored description_html when present", async () => {
    mock = createD1Mock();
    insertJob(mock, "job-desc-1", {
      description_html: "<p>Stored description</p>",
    });
    const response = await loader(
      makeLoaderArgs(
        new Request("https://jobot.example/api/job-description?id=job-desc-1"),
        { DB: mock.d1 },
      ) as never,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toEqual({ id: "job-desc-1", description_html: "<p>Stored description</p>" });
  });

  it("returns 404 when description_html is empty and description_key is missing", async () => {
    mock = createD1Mock();
    insertJob(mock, "job-desc-2", {});
    const response = await loader(
      makeLoaderArgs(
        new Request("https://jobot.example/api/job-description?id=job-desc-2"),
        { DB: mock.d1 },
      ) as never,
    );
    expect(response.status).toBe(404);
  });

  it("returns 404 when description_key does not match the jobs/ object pattern", async () => {
    mock = createD1Mock();
    insertJob(mock, "job-desc-3", { description_key: "evil/object" });
    const response = await loader(
      makeLoaderArgs(
        new Request("https://jobot.example/api/job-description?id=job-desc-3"),
        { DB: mock.d1 },
      ) as never,
    );
    expect(response.status).toBe(404);
  });

  it("fetches the description from R2_PUBLIC_BASE_URL", async () => {
    mock = createD1Mock();
    insertJob(mock, "job-desc-4", { description_key: "jobs/abc-123" });
    const fetchMock = vi.fn(async () => new Response("<p>R2 description</p>"));
    vi.stubGlobal("fetch", fetchMock);

    const response = await loader(
      makeLoaderArgs(
        new Request("https://jobot.example/api/job-description?id=job-desc-4"),
        { DB: mock.d1, R2_PUBLIC_BASE_URL: "https://r2.example.com" },
      ) as never,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe(
      "public, max-age=3600, s-maxage=86400",
    );
    expect(await response.json()).toEqual({
      id: "job-desc-4",
      description_html: "<p>R2 description</p>",
    });
    expect(fetchMock).toHaveBeenCalledWith("https://r2.example.com/jobs/abc-123");
  });

  it("reads the description from JOBS_BUCKET R2 binding when present", async () => {
    mock = createD1Mock();
    insertJob(mock, "job-desc-r2", { description_key: "jobs/r2-key.html" });
    const getMock = vi.fn(async () => ({
      text: async () => "<p>Bucket HTML</p>",
    }));

    const response = await loader(
      makeLoaderArgs(
        new Request("https://jobot.example/api/job-description?id=job-desc-r2"),
        { DB: mock.d1, JOBS_BUCKET: { get: getMock } },
      ) as never,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe(
      "public, max-age=3600, s-maxage=86400",
    );
    expect(await response.json()).toEqual({
      id: "job-desc-r2",
      description_html: "<p>Bucket HTML</p>",
    });
    expect(getMock).toHaveBeenCalledWith("jobs/r2-key.html");
  });

  it("returns 404 when no R2 source is configured", async () => {
    mock = createD1Mock();
    insertJob(mock, "job-desc-5", { description_key: "jobs/abc-123" });
    const response = await loader(
      makeLoaderArgs(
        new Request("https://jobot.example/api/job-description?id=job-desc-5"),
        { DB: mock.d1 },
      ) as never,
    );
    expect(response.status).toBe(404);
  });
});
