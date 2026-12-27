import { afterEach, describe, expect, it, vi } from "vitest";
import { applyIngestBatch, getDb, queryJobs } from "../db/queries";
import { safeHttpUrl, sanitizeHtml } from "../lib/format";
import {
  EXPERIENCE_LEVELS,
  ingestPayloadSchema,
  parseJobsQuery,
  type IngestPayload,
} from "../lib/validation";
import { action as ingestAction } from "../routes/api.ingest";
import { createD1Mock, type D1Mock } from "./d1Mock";

const validJob = {
  id: "abc123def456",
  content_hash: "hash-1",
  source: "greenhouse",
  company: "Acme",
  title: "Backend Engineer",
  apply_url: "https://example.com/jobs/1",
  posted_at: "2026-12-01T00:00:00.000Z",
  first_seen_at: "2026-12-01T00:00:00.000Z",
  last_seen_at: "2026-12-02T00:00:00.000Z",
};

describe("ingestPayloadSchema", () => {
  it("accepts a minimal valid payload and applies defaults", () => {
    const result = ingestPayloadSchema.safeParse({ jobs: [validJob] });

    expect(result.success).toBe(true);
    if (!result.success) return;

    const job = result.data.jobs[0];
    expect(job).toBeDefined();
    expect(job?.external_id).toBe("");
    expect(job?.company_slug).toBe("");
    expect(job?.location).toBe("Remote");
    expect(job?.work_mode).toBe("unknown");
    expect(job?.region).toBe("global");
    expect(job?.role_category).toBe("other");
    expect(job?.experience_level).toBe("unspecified");
    expect(job?.tags).toEqual([]);
    expect(job?.source_url).toBe("");
    expect(job?.description_snippet).toBe("");
    expect(job?.description_html).toBe("");
    expect(job?.is_active).toBe(true);
    expect(result.data.expire_ids).toEqual([]);
    expect(result.data.source_stats).toEqual([]);
  });

  it("accepts an empty payload with safe defaults", () => {
    const result = ingestPayloadSchema.safeParse({});

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.jobs).toEqual([]);
    expect(result.data.expire_ids).toEqual([]);
  });

  it("accepts an optional facet_snapshot matching the JobFacets shape", () => {
    const result = ingestPayloadSchema.safeParse({
      facet_snapshot: {
        totalActive: 3,
        workModes: [{ value: "remote", count: 3 }],
        roleCategories: [],
        regions: [],
        experienceLevels: [],
        sources: [],
        topTags: ["rust", "sqlite"],
        tagCounts: { rust: 2, sqlite: 1 },
      },
    });
    expect(result.success).toBe(true);
  });

  it("rejects facet_snapshot with oversized arrays or tagCounts", () => {
    const base = {
      totalActive: 0,
      workModes: [],
      roleCategories: [],
      regions: [],
      experienceLevels: [],
      sources: [],
      topTags: [],
      tagCounts: {},
    };
    expect(
      ingestPayloadSchema.safeParse({
        facet_snapshot: { ...base, topTags: Array(101).fill("t") },
      }).success,
    ).toBe(false);
    expect(
      ingestPayloadSchema.safeParse({
        facet_snapshot: {
          ...base,
          workModes: Array(101).fill({ value: "remote", count: 1 }),
        },
      }).success,
    ).toBe(false);
    const manyTags: Record<string, number> = {};
    for (let i = 0; i < 1001; i += 1) {
      manyTags[`t${i}`] = 1;
    }
    expect(
      ingestPayloadSchema.safeParse({
        facet_snapshot: { ...base, tagCounts: manyTags },
      }).success,
    ).toBe(false);
  });

  it("normalizes tags to lowercase and removes duplicates", () => {
    const result = ingestPayloadSchema.safeParse({
      jobs: [{ ...validJob, tags: ["TypeScript", "typescript", "Rust"] }],
    });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.jobs[0]?.tags).toEqual(["typescript", "rust"]);
  });

  it("rejects an invalid apply_url", () => {
    const result = ingestPayloadSchema.safeParse({
      jobs: [{ ...validJob, apply_url: "not-a-url" }],
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues[0]?.path).toEqual(["jobs", 0, "apply_url"]);
  });

  it("rejects an invalid work_mode enum", () => {
    const result = ingestPayloadSchema.safeParse({
      jobs: [{ ...validJob, work_mode: "teleport" }],
    });

    expect(result.success).toBe(false);
  });

  it("accepts all valid experience_level values and rejects invalid ones", () => {
    for (const level of EXPERIENCE_LEVELS) {
      const ok = ingestPayloadSchema.safeParse({
        jobs: [{ ...validJob, experience_level: level }],
      });
      expect(ok.success).toBe(true);
      if (ok.success) {
        expect(ok.data.jobs[0]?.experience_level).toBe(level);
      }
    }

    const bad = ingestPayloadSchema.safeParse({
      jobs: [{ ...validJob, experience_level: "principal" }],
    });
    expect(bad.success).toBe(false);
  });

  it("accepts simplify source ids", () => {
    for (const source of ["simplify_newgrad", "simplify_internships"]) {
      const result = ingestPayloadSchema.safeParse({
        jobs: [{ ...validJob, source }],
      });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.jobs[0]?.source).toBe(source);
      }
    }
  });

  it("parses newer source query params", () => {
    for (const source of ["workable", "himalayas", "simplify_newgrad"]) {
      expect(parseJobsQuery(new URLSearchParams(`source=${source}`)).source).toBe(
        source,
      );
    }
  });

  it("parses valid exp query param and ignores invalid values", () => {
    expect(parseJobsQuery(new URLSearchParams("exp=entry")).exp).toBe("entry");
    expect(parseJobsQuery(new URLSearchParams("exp=SENIOR")).exp).toBe("senior");
    expect(parseJobsQuery(new URLSearchParams("exp=beginner")).exp).toBe(
      "beginner",
    );
    expect(parseJobsQuery(new URLSearchParams("exp=wizard")).exp).toBeUndefined();
  });

  it("rejects inverted salary ranges", () => {
    const result = ingestPayloadSchema.safeParse({
      jobs: [{ ...validJob, salary_min: 200_000, salary_max: 100_000 }],
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(
      result.error.issues.some((issue) =>
        issue.path.includes("salary_max"),
      ),
    ).toBe(true);
  });

  it("rejects missing required fields", () => {
    const { title: _title, ...withoutTitle } = validJob;
    const result = ingestPayloadSchema.safeParse({ jobs: [withoutTitle] });

    expect(result.success).toBe(false);
  });

  it("rejects more than 500 jobs in one request", () => {
    const result = ingestPayloadSchema.safeParse({
      jobs: Array.from({ length: 501 }, (_, index) => ({
        ...validJob,
        id: `job-${index}`,
      })),
    });

    expect(result.success).toBe(false);
  });

  it("accepts run metadata and source stats", () => {
    const result = ingestPayloadSchema.safeParse({
      jobs: [],
      expire_ids: ["old-job"],
      source_stats: [
        {
          key: "greenhouse:acme",
          adapter: "greenhouse",
          label: "Acme",
          last_status: "ok",
          active_count: 3,
        },
      ],
      run: {
        started_at: "2026-12-15T20:15:00.000Z",
        finished_at: "2026-12-15T20:16:00.000Z",
        fetched_count: 3,
        inserted_count: 1,
        updated_count: 1,
        expired_count: 1,
        duration_ms: 60_000,
      },
    });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.run?.status).toBe("ok");
    expect(result.data.source_stats[0]?.enabled).toBe(true);
  });

  it("rejects non-http(s) apply_url and source_url schemes", () => {
    for (const bad of [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "ftp://example.com/job",
    ]) {
      expect(
        ingestPayloadSchema.safeParse({
          jobs: [{ ...validJob, apply_url: bad }],
        }).success,
      ).toBe(false);
      expect(
        ingestPayloadSchema.safeParse({
          jobs: [{ ...validJob, source_url: bad }],
        }).success,
      ).toBe(false);
    }

    expect(
      ingestPayloadSchema.safeParse({
        jobs: [{ ...validJob, source_url: "https://example.com/board" }],
      }).success,
    ).toBe(true);
    expect(
      ingestPayloadSchema.safeParse({
        jobs: [{ ...validJob, source_url: "" }],
      }).success,
    ).toBe(true);
  });

  it("rejects object intelligence_json larger than 20000 serialized chars", () => {
    const oversized = { blob: "x".repeat(20_000) };
    const result = ingestPayloadSchema.safeParse({
      jobs: [{ ...validJob, intelligence_json: oversized }],
    });
    expect(result.success).toBe(false);

    const ok = ingestPayloadSchema.safeParse({
      jobs: [{ ...validJob, intelligence_json: { geoScope: "remote_worldwide" } }],
    });
    expect(ok.success).toBe(true);
  });

  it("caps page in parseJobsQuery to 50", () => {
    expect(parseJobsQuery(new URLSearchParams("page=999")).page).toBe(50);
    expect(parseJobsQuery(new URLSearchParams("page=10000")).page).toBe(50);
    expect(parseJobsQuery(new URLSearchParams("page=12")).page).toBe(12);
  });
});

describe("safeHttpUrl and sanitizeHtml href hardening", () => {
  it("safeHttpUrl allows only http and https URLs", () => {
    expect(safeHttpUrl("https://example.com/apply?id=1")).toBe(
      "https://example.com/apply?id=1",
    );
    expect(safeHttpUrl("http://example.com/job")).toBe(
      "http://example.com/job",
    );
    expect(safeHttpUrl("javascript:alert(1)")).toBeNull();
    expect(safeHttpUrl("data:text/html,hi")).toBeNull();
    expect(safeHttpUrl("vbscript:msgbox(1)")).toBeNull();
    expect(safeHttpUrl("ftp://example.com/file")).toBeNull();
    expect(safeHttpUrl("mailto:hi@example.com")).toBeNull();
    expect(safeHttpUrl("https://example.com/\tbad")).toBeNull();
    expect(safeHttpUrl(null)).toBeNull();
    expect(safeHttpUrl(undefined)).toBeNull();
    expect(safeHttpUrl("")).toBeNull();
  });

  it("sanitizeHtml does not promote data-href to href", () => {
    const html = `<a data-href="https://evil.example">Click</a>`;
    expect(sanitizeHtml(html)).toBe("<a>Click</a>");

    const real = `<a data-href="https://evil.example" href="https://good.example">Click</a>`;
    expect(sanitizeHtml(real)).toBe(
      `<a href="https://good.example" target="_blank" rel="noreferrer noopener">Click</a>`,
    );
  });
});

function buildIngestPayload(input: Record<string, unknown>): IngestPayload {
  return ingestPayloadSchema.parse(input);
}

function makeIngestContext(db: D1Database, secret = "test-ingest-secret") {
  return {
    cloudflare: {
      env: {
        DB: db,
        INGEST_SECRET: secret,
      } as unknown as Env,
      ctx: {
        waitUntil: () => {},
        passThroughOnException: () => {},
      },
    },
  };
}

function makeActionArgs(request: Request, db: D1Database, secret?: string): any {
  return {
    request,
    params: {},
    context: makeIngestContext(db, secret),
  };
}

describe("applyIngestBatch", () => {
  let mock: D1Mock | null = null;

  afterEach(() => {
    mock?.close();
    mock = null;
  });

  it("inserts jobs into jobs and jobs_fts so FTS MATCH queries find them", async () => {
    mock = createD1Mock();
    const db = getDb(mock.d1);

    const payload = buildIngestPayload({
      jobs: [
        {
          ...validJob,
          id: "job-fts-1",
          title: "Distributed Systems Engineer",
          company: "Nebula Labs",
          tags: ["Rust", "Postgres"],
          location: "Remote - US",
          description_snippet: "Build fault-tolerant storage engines.",
        },
      ],
    });

    const result = await applyIngestBatch(db, payload);
    expect(result.jobs_upserted).toBe(1);
    expect(result.jobs_expired).toBe(0);

    const storedRows = mock.raw
      .prepare("SELECT id, title, company, tags_text, is_active FROM jobs WHERE id = ?")
      .all("job-fts-1") as Array<Record<string, unknown>>;
    expect(storedRows).toEqual([
      {
        id: "job-fts-1",
        title: "Distributed Systems Engineer",
        company: "Nebula Labs",
        tags_text: "rust postgres",
        is_active: 1,
      },
    ]);

    const ftsByTitle = mock.raw
      .prepare(
        "SELECT j.id FROM jobs j JOIN jobs_fts f ON f.rowid = j.rowid WHERE jobs_fts MATCH ?",
      )
      .all("Distributed") as Array<{ id: string }>;
    expect(ftsByTitle).toEqual([{ id: "job-fts-1" }]);

    const ftsByTag = mock.raw
      .prepare(
        "SELECT j.id FROM jobs j JOIN jobs_fts f ON f.rowid = j.rowid WHERE jobs_fts MATCH ?",
      )
      .all("rust") as Array<{ id: string }>;
    expect(ftsByTag).toEqual([{ id: "job-fts-1" }]);

    const page = await queryJobs(db, parseJobsQuery(new URLSearchParams("q=Nebula")));
    expect(page.total).toBe(1);
    expect(page.jobs[0]?.id).toBe("job-fts-1");
  });

  it("treats re-ingesting with unchanged content_hash while active as a no-op", async () => {
    mock = createD1Mock();
    const db = getDb(mock.d1);

    await applyIngestBatch(
      db,
      buildIngestPayload({
        jobs: [
          {
            ...validJob,
            id: "job-noop-1",
            content_hash: "hash-unchanged",
            last_seen_at: "2026-12-02T00:00:00.000Z",
          },
        ],
      }),
    );

    await applyIngestBatch(
      db,
      buildIngestPayload({
        jobs: [
          {
            ...validJob,
            id: "job-noop-1",
            content_hash: "hash-unchanged",
            last_seen_at: "2026-12-10T12:34:56.000Z",
          },
        ],
      }),
    );

    const row = mock.raw
      .prepare("SELECT content_hash, last_seen_at, is_active FROM jobs WHERE id = ?")
      .get("job-noop-1") as Record<string, unknown>;
    expect(row).toEqual({
      content_hash: "hash-unchanged",
      last_seen_at: "2026-12-02T00:00:00.000Z",
      is_active: 1,
    });

    const ftsMatches = mock.raw
      .prepare(
        "SELECT j.id FROM jobs j JOIN jobs_fts f ON f.rowid = j.rowid WHERE jobs_fts MATCH ?",
      )
      .all("Backend") as Array<{ id: string }>;
    expect(ftsMatches).toEqual([{ id: "job-noop-1" }]);
  });

  it("updates jobs and jobs_fts when re-ingesting with a changed content_hash", async () => {
    mock = createD1Mock();
    const db = getDb(mock.d1);

    await applyIngestBatch(
      db,
      buildIngestPayload({
        jobs: [
          {
            ...validJob,
            id: "job-update-1",
            content_hash: "hash-v1",
            title: "Backend Engineer",
            tags: ["golang"],
            description_snippet: "Maintain legacy billing workers.",
            last_seen_at: "2026-12-02T00:00:00.000Z",
          },
        ],
      }),
    );

    await applyIngestBatch(
      db,
      buildIngestPayload({
        jobs: [
          {
            ...validJob,
            id: "job-update-1",
            content_hash: "hash-v2",
            title: "Staff Platform Architect",
            tags: ["elixir"],
            description_snippet: "Design multi-region inference pipelines.",
            last_seen_at: "2026-12-08T00:00:00.000Z",
          },
        ],
      }),
    );

    const row = mock.raw
      .prepare(
        "SELECT content_hash, title, tags_text, last_seen_at FROM jobs WHERE id = ?",
      )
      .get("job-update-1") as Record<string, unknown>;
    expect(row).toEqual({
      content_hash: "hash-v2",
      title: "Staff Platform Architect",
      tags_text: "elixir",
      last_seen_at: "2026-12-08T00:00:00.000Z",
    });

    const ftsNew = mock.raw
      .prepare(
        "SELECT j.id FROM jobs j JOIN jobs_fts f ON f.rowid = j.rowid WHERE jobs_fts MATCH ?",
      )
      .all("elixir") as Array<{ id: string }>;
    expect(ftsNew).toEqual([{ id: "job-update-1" }]);

    const ftsOld = mock.raw
      .prepare(
        "SELECT j.id FROM jobs j JOIN jobs_fts f ON f.rowid = j.rowid WHERE jobs_fts MATCH ?",
      )
      .all("golang") as Array<{ id: string }>;
    expect(ftsOld).toEqual([]);
  });

  it("expires jobs via expire_ids setting is_active = 0 without breaking jobs_fts", async () => {
    mock = createD1Mock();
    const db = getDb(mock.d1);

    await applyIngestBatch(
      db,
      buildIngestPayload({
        jobs: [
          {
            ...validJob,
            id: "job-exp-1",
            title: "Kubernetes Infrastructure Engineer",
            tags: ["kubernetes"],
          },
          {
            ...validJob,
            id: "job-exp-2",
            title: "Kubernetes Security Engineer",
            tags: ["kubernetes"],
          },
        ],
      }),
    );

    const expireResult = await applyIngestBatch(
      db,
      buildIngestPayload({
        jobs: [],
        expire_ids: ["job-exp-1"],
      }),
    );
    expect(expireResult.jobs_expired).toBe(1);

    const activeStates = mock.raw
      .prepare("SELECT id, is_active FROM jobs ORDER BY id ASC")
      .all() as Array<{ id: string; is_active: number }>;
    expect(activeStates).toEqual([
      { id: "job-exp-1", is_active: 0 },
      { id: "job-exp-2", is_active: 1 },
    ]);

    expect(() =>
      mock?.raw.exec("INSERT INTO jobs_fts(jobs_fts) VALUES('integrity-check');"),
    ).not.toThrow();

    const activeFtsMatches = mock.raw
      .prepare(
        "SELECT j.id FROM jobs j JOIN jobs_fts f ON f.rowid = j.rowid WHERE jobs_fts MATCH ? AND j.is_active = 1",
      )
      .all("kubernetes") as Array<{ id: string }>;
    expect(activeFtsMatches).toEqual([{ id: "job-exp-2" }]);

    const page = await queryJobs(
      db,
      parseJobsQuery(new URLSearchParams("q=kubernetes")),
    );
    expect(page.total).toBe(1);
    expect(page.jobs[0]?.id).toBe("job-exp-2");
  });
});

describe("api.ingest action", () => {
  let mock: D1Mock | null = null;

  afterEach(() => {
    mock?.close();
    mock = null;
    vi.restoreAllMocks();
  });

  it("ingests a valid authenticated request and returns 200 JSON", async () => {
    mock = createD1Mock();
    const request = new Request("https://jobot.example/api/ingest", {
      method: "POST",
      headers: {
        authorization: "Bearer test-ingest-secret",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jobs: [{ ...validJob, id: "api-job-1", title: "Cloudflare Worker Engineer" }],
      }),
    });

    const response = await ingestAction(makeActionArgs(request, mock.d1));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");

    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      ok: true,
      jobs_upserted: 1,
      jobs_expired: 0,
      sources_updated: 0,
      run_recorded: false,
      rows_written: 1,
      jobs_pruned: 0,
    });

    const ftsMatches = mock.raw
      .prepare(
        "SELECT j.id FROM jobs j JOIN jobs_fts f ON f.rowid = j.rowid WHERE jobs_fts MATCH ?",
      )
      .all("Cloudflare") as Array<{ id: string }>;
    expect(ftsMatches).toEqual([{ id: "api-job-1" }]);
  });

  it("returns 500 JSON { error: 'ingest_failed' } without leaking D1 errors", async () => {
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    const failingDb = {
      prepare() {
        return {
          bind() {
            return this;
          },
        };
      },
      async batch() {
        throw new Error("D1_ERROR: SQLITE_FULL database or disk is full");
      },
      async exec() {
        throw new Error("D1_ERROR: SQLITE_FULL database or disk is full");
      },
    } as unknown as D1Database;

    const request = new Request("https://jobot.example/api/ingest", {
      method: "POST",
      headers: {
        authorization: "Bearer test-ingest-secret",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jobs: [{ ...validJob, id: "fail-job-1" }],
      }),
    });

    const response = await ingestAction(makeActionArgs(request, failingDb));
    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toBe("no-store");

    const body = (await response.json()) as { error: string };
    expect(body).toEqual({
      error: "ingest_failed",
    });
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      "ingest_failed",
      expect.objectContaining({
        message: "D1_ERROR: SQLITE_FULL database or disk is full",
        jobs: 1,
      }),
    );
  });
});
