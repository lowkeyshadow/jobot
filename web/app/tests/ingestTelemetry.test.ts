import { afterEach, describe, expect, it } from "vitest";
import { applyIngestBatch, getDb, queryJobs } from "../db/queries";
import { ingestPayloadSchema, parseJobsQuery } from "../lib/validation";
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

function buildIngestPayload(input: Record<string, unknown>) {
  return ingestPayloadSchema.parse(input);
}

function insertInactiveOldJob(mock: D1Mock, id: string): void {
  mock.raw
    .prepare(
      `INSERT INTO jobs (
        id, content_hash, source, company, title, apply_url,
        posted_at, first_seen_at, last_seen_at, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
    )
    .run(
      id,
      `hash-${id}`,
      "greenhouse",
      "Acme",
      "Old Expired Job",
      `https://example.com/apply/${id}`,
      "2025-01-01T00:00:00.000Z",
      "2025-01-01T00:00:00.000Z",
      "2025-01-01T00:00:00.000Z",
    );
}

describe("ingest telemetry", () => {
  let mock: D1Mock | null = null;

  afterEach(() => {
    mock?.close();
    mock = null;
  });

  it("defaults description_key to an empty string", () => {
    const result = ingestPayloadSchema.safeParse({ jobs: [validJob] });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.jobs[0]?.description_key).toBe("");
    }
  });

  it("persists description_key from the ingest payload", async () => {
    mock = createD1Mock();
    const db = getDb(mock.d1);

    const result = await applyIngestBatch(
      db,
      buildIngestPayload({
        jobs: [
          {
            ...validJob,
            id: "job-desc-key-1",
            description_key: "jobs/abc-123",
            description_html: "<p>Full description</p>",
          },
        ],
      }),
    );

    expect(result.rows_written).toBe(1);

    const rows = mock.raw
      .prepare("SELECT description_key, description_html FROM jobs WHERE id = ?")
      .all("job-desc-key-1") as Array<Record<string, unknown>>;
    expect(rows).toEqual([
      { description_key: "jobs/abc-123", description_html: "<p>Full description</p>" },
    ]);
  });

  it("sums rows_written across batch results", async () => {
    mock = createD1Mock();
    const db = getDb(mock.d1);

    const result = await applyIngestBatch(
      db,
      buildIngestPayload({
        jobs: [
          { ...validJob, id: "job-rows-1" },
          { ...validJob, id: "job-rows-2" },
        ],
      }),
    );

    expect(result.rows_written).toBe(2);
    expect(result.jobs_pruned).toBe(0);
  });

  it("reports jobs_pruned and deletes up to 50 expired rows", async () => {
    mock = createD1Mock();
    const db = getDb(mock.d1);

    insertInactiveOldJob(mock, "job-prune-1");

    const result = await applyIngestBatch(
      db,
      buildIngestPayload({
        jobs: [],
        expire_ids: [],
        prune_before: "2026-01-01T00:00:00.000Z",
      }),
    );

    expect(result.jobs_pruned).toBe(1);
    expect(result.rows_written).toBe(1);

    const rows = mock.raw
      .prepare("SELECT id FROM jobs WHERE id = ?")
      .all("job-prune-1") as Array<{ id: string }>;
    expect(rows).toEqual([]);
  });

  it("deletes at most 50 rows per prune_before run", async () => {
    mock = createD1Mock();
    const db = getDb(mock.d1);

    const insertOld = mock.raw.prepare(
      `INSERT INTO jobs (
        id, content_hash, source, company, title, apply_url,
        posted_at, first_seen_at, last_seen_at, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
    );
    for (let index = 0; index < 60; index += 1) {
      insertOld.run(
        `job-prune-many-${index}`,
        `hash-job-prune-many-${index}`,
        "greenhouse",
        "Acme",
        `Old Job ${index}`,
        `https://example.com/apply/${index}`,
        "2025-01-01T00:00:00.000Z",
        "2025-01-01T00:00:00.000Z",
        "2025-01-01T00:00:00.000Z",
      );
    }

    const result = await applyIngestBatch(
      db,
      buildIngestPayload({
        jobs: [],
        expire_ids: [],
        prune_before: "2026-01-01T00:00:00.000Z",
      }),
    );

    expect(result.jobs_pruned).toBe(50);

    const remaining = mock.raw
      .prepare("SELECT count(*) AS total FROM jobs WHERE id LIKE 'job-prune-many-%'")
      .get() as { total: number };
    expect(remaining.total).toBe(10);
  });

  it("rejects an invalid prune_before timestamp", () => {
    const result = ingestPayloadSchema.safeParse({
      jobs: [],
      prune_before: "not-a-timestamp",
    });
    expect(result.success).toBe(false);
  });

  it("keeps active jobs even when prune_before is set", async () => {
    mock = createD1Mock();
    const db = getDb(mock.d1);

    await applyIngestBatch(
      db,
      buildIngestPayload({
        jobs: [
          { ...validJob, id: "job-keep-1", last_seen_at: "2026-12-02T00:00:00.000Z" },
        ],
      }),
    );

    const result = await applyIngestBatch(
      db,
      buildIngestPayload({
        jobs: [],
        expire_ids: [],
        prune_before: "2026-01-01T00:00:00.000Z",
      }),
    );

    expect(result.jobs_pruned).toBe(0);

    const rows = mock.raw
      .prepare("SELECT id FROM jobs WHERE id = ?")
      .all("job-keep-1") as Array<{ id: string }>;
    expect(rows).toHaveLength(1);
  });

  it("skips redundant source stat writes when nothing changed", async () => {
    mock = createD1Mock();
    const db = getDb(mock.d1);

    const sourceStat = {
      key: "greenhouse:acme",
      adapter: "greenhouse",
      label: "Acme",
      last_status: "ok",
      active_count: 3,
      etag: "etag-v1",
    };

    const first = await applyIngestBatch(
      db,
      buildIngestPayload({ source_stats: [sourceStat] }),
    );
    expect(first.rows_written).toBe(1);

    const second = await applyIngestBatch(
      db,
      buildIngestPayload({ source_stats: [sourceStat] }),
    );
    expect(second.rows_written).toBe(0);

    const rows = mock.raw
      .prepare(
        "SELECT key, etag, last_status, active_count FROM sources",
      )
      .all() as Array<Record<string, unknown>>;
    expect(rows).toEqual([
      { key: "greenhouse:acme", etag: "etag-v1", last_status: "ok", active_count: 3 },
    ]);
  });

  it("uses SUM(sources.active_count) for completely unfiltered queries", async () => {
    mock = createD1Mock();
    const db = getDb(mock.d1);

    const insertJob = mock.raw.prepare(
      `INSERT INTO jobs (
        id, content_hash, source, company, title, apply_url,
        posted_at, first_seen_at, last_seen_at, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    );
    for (let index = 0; index < 3; index += 1) {
      insertJob.run(
        `job-unfiltered-${index}`,
        `hash-unfiltered-${index}`,
        "greenhouse",
        `Company ${index}`,
        `Engineer ${index}`,
        `https://example.com/apply/${index}`,
        "2026-12-01T00:00:00.000Z",
        "2026-12-01T00:00:00.000Z",
        "2026-12-01T00:00:00.000Z",
      );
    }

    const page = await queryJobs(db, parseJobsQuery(new URLSearchParams("")));
    expect(page.total).toBe(3);

    mock.raw
      .prepare(
        `INSERT INTO sources (key, adapter, label, enabled, active_count)
         VALUES (?, ?, ?, ?, ?), (?, ?, ?, ?, ?)`,
      )
      .run(
        "greenhouse:acme",
        "greenhouse",
        "Acme",
        1,
        2,
        "ashby:acme",
        "ashby",
        "Acme",
        1,
        3,
      );

    const pageWithSources = await queryJobs(db, parseJobsQuery(new URLSearchParams("")));
    expect(pageWithSources.total).toBe(5);
  });
});
