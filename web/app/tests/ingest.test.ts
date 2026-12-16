import { describe, expect, it } from "vitest";
import {
  EXPERIENCE_LEVELS,
  ingestPayloadSchema,
  parseJobsQuery,
} from "../lib/validation";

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
});
