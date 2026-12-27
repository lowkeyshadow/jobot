import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { and } from "drizzle-orm";
import {
  applyIngestBatch,
  buildJobsWhereConditions,
  computeSalaryUsdMax,
  extractGeoScope,
  getDb,
  getHiddenJobIdsForUser,
  getJobFacets,
  getRadarTelemetry,
  jobMatchesQueryFilter,
  queryJobs,
  refreshFacetSnapshot,
} from "../db/queries";
import { jobs } from "../db/schema";
import { formatSalary } from "../lib/format";
import {
  emptyUserInterests,
  findInterestRecommendationsForUser,
  loadUserSavedJobs,
  type UserInterests,
} from "../lib/interests";
import { profileFromInterests } from "../lib/matching";
import { emptyRadarFilters, type Radar } from "../lib/radars";
import { loadUserSyncState } from "../lib/session";
import { ingestPayloadSchema, parseJobsQuery, type JobsQueryInput } from "../lib/validation";
import { createD1Mock, type D1Mock } from "./d1Mock";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function makeEnv(mock: D1Mock): Env {
  return { DB: mock.d1 } as unknown as Env;
}

function insertUser(mock: D1Mock, id: string, theme = "dark"): void {
  const now = new Date().toISOString();
  mock.raw
    .prepare(
      `INSERT INTO users (id, email, theme, created_at, updated_at, last_login_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(id, `${id}@example.com`, theme, now, now, now);
}

function insertJob(
  mock: D1Mock,
  seed: {
    id: string;
    company: string;
    firstSeenAt: string;
    descriptionHtml?: string;
    descriptionSnippet?: string;
    roleCategory?: string;
    tags?: string[];
  },
): void {
  const tags = seed.tags ?? [];
  mock.raw
    .prepare(
      `INSERT INTO jobs (
        id, content_hash, source, external_id, company, company_slug, title,
        location, work_mode, region, role_category, experience_level,
        tags_json, tags_text, salary_min, salary_max, salary_currency,
        apply_url, source_url, description_snippet, description_html,
        posted_at, first_seen_at, last_seen_at, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      seed.id,
      `hash-${seed.id}`,
      "greenhouse",
      "",
      seed.company,
      seed.company.toLowerCase().replace(/\s+/g, "-"),
      `${seed.company} Engineer`,
      "Remote",
      "remote",
      "global",
      seed.roleCategory ?? "backend",
      "senior",
      JSON.stringify(tags),
      tags.join(" "),
      null,
      null,
      null,
      `https://example.com/apply/${seed.id}`,
      "",
      seed.descriptionSnippet ?? "Snippet",
      seed.descriptionHtml ?? "<p>Full HTML description</p>",
      seed.firstSeenAt,
      seed.firstSeenAt,
      seed.firstSeenAt,
      1,
    );
}

describe("DB & backend performance optimizations", () => {
  let mock: D1Mock;
  let env: Env;

  beforeEach(() => {
    mock = createD1Mock();
    env = makeEnv(mock);
  });

  afterEach(() => {
    mock.close();
  });

  it("getRadarTelemetry skips jobs count and source list when includeSources is false and activeJobsCount is provided", async () => {
    mock.raw
      .prepare(
        `INSERT INTO sources (key, adapter, label, enabled, last_run_at, last_status, active_count)
         VALUES (?, ?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "src-a",
        "greenhouse",
        "Source A",
        1,
        "2026-06-01T10:00:00.000Z",
        "ok",
        10,
        "src-b",
        "ashby",
        "Source B",
        1,
        "2026-06-01T10:00:00.000Z",
        "ok",
        0,
      );
    mock.raw
      .prepare(
        `INSERT INTO ingest_runs (started_at, finished_at, status, fetched_count, inserted_count, updated_count, expired_count, duration_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "2026-06-01T09:55:00.000Z",
        "2026-06-01T10:00:00.000Z",
        "success",
        10,
        2,
        1,
        0,
        500,
      );

    const db = getDb(env.DB);
    const before = mock.prepareCount();
    const telemetry = await getRadarTelemetry(db, {
      includeSources: false,
      activeJobsCount: 42,
    });
    const preparesUsed = mock.prepareCount() - before;

    expect(preparesUsed).toBe(2);
    expect(telemetry).toEqual({
      lastIngestAt: "2026-06-01T10:00:00.000Z",
      lastIngestStatus: "success",
      lastCompletedIngestAt: "2026-06-01T10:00:00.000Z",
      activeJobs: 42,
      activeSources: 1,
      totalSources: 2,
      sources: [],
      healthySources: 2,
      failedSourcesCount: 0,
      pendingSourcesCount: 0,
      failedSources: [],
      lastSuccessfulIngestAt: "2026-06-01T10:00:00.000Z",
      lastRun: {
        startedAt: "2026-06-01T09:55:00.000Z",
        finishedAt: "2026-06-01T10:00:00.000Z",
        status: "success",
        fetchedCount: 10,
        insertedCount: 2,
        updatedCount: 1,
        expiredCount: 0,
        durationMs: 500,
        duplicateCount: 0,
        notes: null,
      },
    });

    const fullBefore = mock.prepareCount();
    const fullTelemetry = await getRadarTelemetry(db);
    expect(mock.prepareCount() - fullBefore).toBe(3);
    expect(fullTelemetry.sources).toHaveLength(2);
    expect(fullTelemetry.activeJobs).toBe(0);
  });

  it("loadUserSavedJobs omits descriptionHtml when includeDescriptionHtml is false", async () => {
    insertUser(mock, "user-1");
    insertJob(mock, {
      id: "job-saved-1",
      company: "Acme",
      firstSeenAt: "2026-05-01T00:00:00.000Z",
      descriptionSnippet: "Short summary",
      descriptionHtml: "<p>Heavy HTML body</p>",
    });
    mock.raw
      .prepare(
        `INSERT INTO user_job_states (user_id, job_id, state, updated_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run("user-1", "job-saved-1", "saved", "2026-05-02T00:00:00.000Z");

    const slim = await loadUserSavedJobs(env, "user-1", {
      includeDescriptionHtml: false,
    });
    expect(slim).toHaveLength(1);
    expect(slim[0]?.job.descriptionHtml).toBe("");
    expect(slim[0]?.job.descriptionSnippet).toBe("Short summary");
    expect(slim[0]?.savedAt).toBe("2026-05-02T00:00:00.000Z");

    const full = await loadUserSavedJobs(env, "user-1");
    expect(full[0]?.job.descriptionHtml).toBe("<p>Heavy HTML body</p>");
  });

  it("findInterestRecommendationsForUser reuses interests/radars, omits descriptionHtml, and skips companyFirstSeen for jobs >7d old", async () => {
    insertUser(mock, "user-1");
    const now = Date.now();
    const oldFirstSeen = new Date(now - 10 * DAY_MS).toISOString();
    insertJob(mock, {
      id: "job-old-1",
      company: "OldCorp",
      roleCategory: "backend",
      tags: ["rust"],
      firstSeenAt: oldFirstSeen,
      descriptionSnippet: "Build Rust APIs",
      descriptionHtml: "<p>Very large HTML payload</p>",
    });

    const interests: UserInterests = {
      ...emptyUserInterests(),
      roles: ["backend"],
      companies: ["oldcorp"],
    };
    const radars: Radar[] = [
      {
        id: "radar-1",
        name: "Rust",
        builtin: false,
        createdAt: oldFirstSeen,
        filters: { ...emptyRadarFilters(), tags: ["rust"] },
      },
    ];

    const beforeOld = mock.prepareCount();
    const oldResult = await findInterestRecommendationsForUser(env, "user-1", {
      includeDescriptionHtml: false,
      interests,
      radars,
      profile: profileFromInterests(interests),
      feedbackAdjustments: null,
    });
    const oldPrepares = mock.prepareCount() - beforeOld;

    // Only the jobs query executes: interests, radars, and companyFirstSeen are skipped.
    expect(oldPrepares).toBe(1);
    expect(oldResult.jobs).toHaveLength(1);
    expect(oldResult.jobs[0]?.job.id).toBe("job-old-1");
    expect(oldResult.jobs[0]?.job.descriptionHtml).toBe("");
    expect(oldResult.jobs[0]?.isNewCompany).toBe(false);
    expect(oldResult.jobs[0]?.reasons).toContain("radar:Rust");

    // When a matching job is within 7 days, companyFirstSeen query runs as expected.
    insertJob(mock, {
      id: "job-new-1",
      company: "NewCorp",
      roleCategory: "backend",
      firstSeenAt: new Date(now - 2 * DAY_MS).toISOString(),
    });
    const recentInterests: UserInterests = {
      ...emptyUserInterests(),
      roles: ["backend"],
    };

    const beforeNew = mock.prepareCount();
    const newResult = await findInterestRecommendationsForUser(env, "user-1", {
      includeDescriptionHtml: false,
      interests: recentInterests,
      radars: [],
      profile: profileFromInterests(recentInterests),
      feedbackAdjustments: null,
    });
    const newPrepares = mock.prepareCount() - beforeNew;

    expect(newPrepares).toBe(2);
    const newCorpEntry = newResult.jobs.find(
      (entry) => entry.job.id === "job-new-1",
    );
    expect(newCorpEntry?.isNewCompany).toBe(true);
    expect(newCorpEntry?.job.descriptionHtml).toBe("");
  });

  it("loadUserSyncState batches its 3 queries in a single db.batch call", async () => {
    insertUser(mock, "user-1", "light");
    const state = await loadUserSyncState(env, "user-1");

    expect(state.theme).toBe("light");
    expect(mock.batchSizes).toEqual([3]);
  });

  it("formatSalary formats valid and fallback currencies consistently", () => {
    expect(
      formatSalary({
        salaryMin: 100_000,
        salaryMax: 150_000,
        salaryCurrency: "usd",
      }),
    ).toBe("$100K–$150K");
    expect(
      formatSalary({
        salaryMin: 80_000,
        salaryMax: null,
        salaryCurrency: "EUR",
      }),
    ).toBe("€80K+");
    expect(
      formatSalary({
        salaryMin: null,
        salaryMax: 90_000,
        salaryCurrency: "ZZZ",
      }),
    ).toBe("up to ZZZ 90K");
  });
});

describe("jobMatchesQueryFilter consistency & dedupe", () => {
  let mock: D1Mock;
  let env: Env;

  beforeEach(() => {
    mock = createD1Mock();
    env = { DB: mock.d1 } as unknown as Env;
  });

  afterEach(() => {
    mock.close();
  });

  function insertJob(
    mock: D1Mock,
    seed: { id: string; company: string; title?: string; region?: string; intelligenceJson?: string; firstSeenAt: string },
  ): void {
    mock.raw
      .prepare(
        `INSERT INTO jobs (
          id, content_hash, source, external_id, company, company_slug, title,
          location, work_mode, region, role_category, experience_level,
          tags_json, tags_text, salary_min, salary_max, salary_currency,
          apply_url, source_url, description_snippet, description_html,
          posted_at, first_seen_at, last_seen_at, is_active, intelligence_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        seed.id,
        `hash-${seed.id}`,
        "greenhouse",
        "",
        seed.company,
        seed.company.toLowerCase().replace(/\s+/g, "-"),
        seed.title ?? `${seed.company} Role`,
        "Remote",
        "remote",
        seed.region ?? "global",
        "backend",
        "mid",
        "[]",
        "",
        null,
        null,
        null,
        `https://example.com/apply/${seed.id}`,
        "",
        "",
        "",
        seed.firstSeenAt,
        seed.firstSeenAt,
        seed.firstSeenAt,
        1,
        seed.intelligenceJson ?? "{}",
      );
  }

  it("jobMatchesQueryFilter matches queryJobs results for eligibleCountry IN", async () => {
    const now = new Date().toISOString();
    insertJob(mock, {
      id: "j-india",
      company: "IndiaCo",
      region: "india",
      firstSeenAt: now,
    });
    insertJob(mock, {
      id: "j-uncertain-global",
      company: "GlobalCo",
      region: "global",
      firstSeenAt: now,
    });
    insertJob(mock, {
      id: "j-worldwide",
      company: "WorldCo",
      region: "global",
      intelligenceJson: JSON.stringify({ geoScope: "remote_worldwide" }),
      firstSeenAt: now,
    });

    const db = getDb(env.DB);
    const input: JobsQueryInput = {
      tags: [],
      tagMode: "any",
      eligibleCountry: "IN",
      geoMode: "confirmed",
      roles: ["backend"],
      salaryOnly: false,
      sort: "best_match",
      page: 1,
      pageSize: 20,
      q: undefined,
      modes: undefined,
      region: undefined,
      regions: undefined,
      exp: undefined,
      exps: undefined,
      source: undefined,
      sources: undefined,
      excludeTags: undefined,
      excludeTerms: undefined,
      days: undefined,
      minSalary: undefined,
      queries: undefined,
      locations: undefined,
      nl: undefined,
      scored: undefined,
    };
    const result = await queryJobs(db, input);
    const dbIds = new Set(result.jobs.map((j) => j.id));
    expect(dbIds).toContain("j-india");
    expect(dbIds).toContain("j-worldwide");
    expect(dbIds).not.toContain("j-uncertain-global");

    for (const job of result.jobs) {
      expect(jobMatchesQueryFilter(job, input, Date.now())).toBe(true);
    }
  });

  it("jobDedupeKey strips careers/jobs/hiring/team suffixes", async () => {
    const now = new Date().toISOString();
    insertJob(mock, { id: "j1", company: "Acme Careers", title: "Backend Engineer", firstSeenAt: now });
    insertJob(mock, { id: "j2", company: "Acme Jobs", title: "Backend Engineer", firstSeenAt: now });
    insertJob(mock, { id: "j3", company: "Acme Hiring", title: "Backend Engineer", firstSeenAt: now });
    insertJob(mock, { id: "j4", company: "Acme Team", title: "Backend Engineer", firstSeenAt: now });
    insertJob(mock, { id: "j5", company: "Acme", title: "Backend Engineer", firstSeenAt: now });

    const db = getDb(env.DB);
    const input = parseJobsQuery(new URLSearchParams("role=backend"));
    const result = await queryJobs(db, input);
    const ids = result.jobs.map((j) => j.id).sort();
    // All five companies dedupe to the same key "acme:backend engineer", so only one survives.
    expect(ids).toHaveLength(1);
  });
});

describe("D1 row-read optimizations", () => {
  let mock: D1Mock;
  let env: Env;

  beforeEach(() => {
    mock = createD1Mock();
    env = makeEnv(mock);
  });

  afterEach(() => {
    mock.close();
  });

  function insertSimpleJob(id: string): void {
    mock.raw
      .prepare(
        `INSERT INTO jobs (
          id, content_hash, source, company, title, role_category, apply_url,
          posted_at, first_seen_at, last_seen_at, is_active
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      )
      .run(
        id,
        `hash-${id}`,
        "greenhouse",
        `Company ${id}`,
        "Backend Engineer",
        "backend",
        `https://example.com/apply/${id}`,
        "2026-12-01T00:00:00.000Z",
        "2026-12-01T00:00:00.000Z",
        "2026-12-01T00:00:00.000Z",
      );
  }

  it("pre-fetches hidden job ids once and uses IN/EXISTS fallback by count", async () => {
    insertUser(mock, "user-1");
    insertSimpleJob("job-hidden");
    insertSimpleJob("job-visible");
    mock.raw
      .prepare(
        `INSERT INTO user_job_states (user_id, job_id, state, updated_at)
         VALUES (?, ?, ?, ?), (?, ?, ?, ?)`,
      )
      .run(
        "user-1",
        "job-hidden",
        "hidden",
        "2026-12-02T00:00:00.000Z",
        "user-1",
        "job-visible",
        "saved",
        "2026-12-02T00:00:00.000Z",
      );

    const db = getDb(env.DB);
    expect(await getHiddenJobIdsForUser(db, "user-1")).toEqual(["job-hidden"]);

    const before = mock.prepareCount();
    const page = await queryJobs(db, parseJobsQuery(new URLSearchParams("")), {
      excludeHiddenForUserId: "user-1",
    });
    const preparesUsed = mock.prepareCount() - before;

    expect(page.jobs.map((job) => job.id)).toEqual(["job-visible"]);
    expect(page.total).toBe(1);
    // Hidden prefetch + rows query; filtered COUNT(*) is skipped.
    expect(preparesUsed).toBe(2);

    const emptyInput = parseJobsQuery(new URLSearchParams(""));
    const zero = buildJobsWhereConditions(emptyInput, {
      excludeHiddenForUserId: "user-1",
      hiddenJobIds: [],
    });
    expect(zero.isCompletelyUnfiltered).toBe(true);
    const zeroSql = db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(...zero.conditions))
      .toSQL();
    expect(zeroSql.sql).not.toContain("user_job_states");
    expect(zeroSql.sql.toLowerCase()).not.toContain("not in");

    const small = buildJobsWhereConditions(emptyInput, {
      excludeHiddenForUserId: "user-1",
      hiddenJobIds: ["job-a", "job-b"],
    });
    const smallSql = db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(...small.conditions))
      .toSQL();
    expect(smallSql.sql).toContain('"jobs"."id" not in');
    expect(smallSql.params).toEqual([1, "job-a", "job-b"]);

    const manyIds = Array.from({ length: 41 }, (_, index) => `job-${index}`);
    const large = buildJobsWhereConditions(emptyInput, {
      excludeHiddenForUserId: "user-1",
      hiddenJobIds: manyIds,
    });
    const largeSql = db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(...large.conditions))
      .toSQL();
    expect(largeSql.sql).toContain(
      "NOT EXISTS (SELECT 1 FROM user_job_states WHERE user_id = ? AND job_id = jobs.id AND state = 'hidden')",
    );
    expect(largeSql.params).toEqual([1, "user-1"]);
  });

  it("combines all FTS5 NOT IN exclusions into one clause", async () => {
    const db = getDb(env.DB);
    const input = parseJobsQuery(
      new URLSearchParams("roles=backend&exps=mid&regions=india&exclude_tags=python"),
    );
    const { conditions } = buildJobsWhereConditions(input, {});
    const compiled = db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(...conditions))
      .toSQL();

    const matches = compiled.sql.match(
      /NOT IN \(SELECT rowid FROM jobs_fts WHERE jobs_fts MATCH/g,
    );
    expect(matches).toHaveLength(1);

    const combined = compiled.params.find(
      (param): param is string =>
        typeof param === "string" && param.includes('location : "us only"'),
    );
    expect(combined).toBeDefined();
    expect(combined).toContain('title : "counsel"');
    expect(combined).toContain('title : "senior"');
    expect(combined).toContain('tags_text : "python"');
    expect(combined).toContain('description_snippet : "must reside in europe"');
    expect(combined).toContain(") OR (");
  });

  it("trims India LIKE clauses and moves phrase exclusions to FTS5", async () => {
    const db = getDb(env.DB);
    const input = parseJobsQuery(new URLSearchParams("country=IN"));
    const { conditions } = buildJobsWhereConditions(input, {});
    const compiled = db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(...conditions))
      .toSQL();

    expect(compiled.sql).toContain("LIKE '%remote_us_only%'");
    expect(compiled.sql).toContain("LIKE '%remote_eu_only%'");
    expect(compiled.sql).not.toContain('"geoscope":"remote_us_only"');
    expect(compiled.sql).not.toContain('"geo_scope":"remote_us_only"');
    expect(compiled.sql).not.toContain("jobs.location");
    expect(compiled.sql).not.toContain("jobs.description_snippet");

    const combined = compiled.params.find(
      (param): param is string =>
        typeof param === "string" && param.includes('location : "us only"'),
    );
    expect(combined).toBeDefined();
    for (const phrase of [
      'location : "us only"',
      'location : "united states only"',
      'description_snippet : "us only"',
      'description_snippet : "united states only"',
      'description_snippet : "authorized to work in the united states"',
      'description_snippet : "must reside in the us"',
      'description_snippet : "must be located in the us"',
      'location : "eu only"',
      'location : "europe only"',
      'description_snippet : "eu only"',
      'description_snippet : "europe only"',
      'description_snippet : "must reside in europe"',
    ]) {
      expect(combined).toContain(phrase);
    }
  });

  it("skips filtered COUNT(*) when fetched rows are below fetchLimit", async () => {
    insertSimpleJob("job-1");
    insertSimpleJob("job-2");
    const db = getDb(env.DB);
    const before = mock.prepareCount();
    const page = await queryJobs(
      db,
      parseJobsQuery(new URLSearchParams("role=backend")),
    );
    const preparesUsed = mock.prepareCount() - before;

    expect(page.total).toBe(2);
    expect(page.jobs).toHaveLength(2);
    expect(preparesUsed).toBe(1);
  });

  it("keeps total bound params strictly below 90 with many companies, hiddenJobIds, and filters", () => {
    const db = getDb(env.DB);
    const companies = Array.from({ length: 50 }, (_, i) => `company-${i}`);
    const hiddenJobIds = Array.from({ length: 60 }, (_, i) => `hidden-${i}`);
    const interests: UserInterests = {
      ...emptyUserInterests(),
      roles: ["backend", "frontend", "fullstack", "swe"],
      workModes: ["remote", "hybrid"],
      regions: ["global", "india", "us"],
      experienceLevels: ["internship", "fresher", "entry"],
      companies,
      excludedSkills: ["cobol"],
    };
    const input = parseJobsQuery(
      new URLSearchParams(
        "q=rust&days=7&locations=bangalore&sources=greenhouse,lever,ashby,workable,rippling",
      ),
    );
    const { conditions } = buildJobsWhereConditions(input, {
      interests,
      hiddenJobIds,
      excludeHiddenForUserId: "user-1",
    });
    const compiled = db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(...conditions))
      .limit(2500)
      .toSQL();
    expect(compiled.params.length).toBeLessThan(90);

    const noUserId = buildJobsWhereConditions(input, {
      interests,
      hiddenJobIds,
    });
    const compiledNoUser = db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(...noUserId.conditions))
      .limit(2500)
      .toSQL();
    expect(compiledNoUser.params.length).toBeLessThan(90);
  });

  it("omits descriptionHtml in queryJobs and clamps page to 50", async () => {
    mock.raw
      .prepare(
        `INSERT INTO jobs (
          id, content_hash, source, company, title, role_category, apply_url,
          description_snippet, description_html,
          posted_at, first_seen_at, last_seen_at, is_active
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      )
      .run(
        "job-slim-1",
        "hash-slim-1",
        "greenhouse",
        "SlimCo",
        "Backend Engineer",
        "backend",
        "https://example.com/apply/slim-1",
        "Short snippet",
        "<p>Huge HTML payload</p>",
        "2026-12-01T00:00:00.000Z",
        "2026-12-01T00:00:00.000Z",
        "2026-12-01T00:00:00.000Z",
      );

    const db = getDb(env.DB);
    const result = await queryJobs(
      db,
      parseJobsQuery(new URLSearchParams("role=backend")),
    );
    expect(result.jobs[0]?.descriptionHtml).toBe("");
    expect(result.jobs[0]?.descriptionSnippet).toBe("Short snippet");

    const clamped = await queryJobs(db, {
      ...parseJobsQuery(new URLSearchParams("role=backend")),
      page: 999,
      pageSize: 50,
    });
    expect(clamped.page).toBe(50);
  });

  it("extractGeoScope and computeSalaryUsdMax normalize values cleanly", () => {
    expect(extractGeoScope('{"geoScope":"Remote_US_Only"}')).toBe(
      "remote_us_only",
    );
    expect(extractGeoScope('{"geo_scope":"remote_worldwide"}')).toBe(
      "remote_worldwide",
    );
    expect(extractGeoScope('{"scope":"remote_eu_only"}')).toBe("remote_eu_only");
    expect(extractGeoScope("not-json")).toBe("");
    expect(extractGeoScope("")).toBe("");
    expect(extractGeoScope(null)).toBe("");

    expect(computeSalaryUsdMax(100_000, 150_000, "USD")).toBe(150_000);
    expect(computeSalaryUsdMax(100_000, null, "EUR")).toBe(108_000);
    expect(computeSalaryUsdMax(null, 100_000, "gbp")).toBe(125_000);
    expect(computeSalaryUsdMax(null, null, "USD")).toBeNull();
    expect(computeSalaryUsdMax(50_000, 80_000, "")).toBe(80_000);
  });

  it("getJobFacets reads snapshot row id=1 in 1 query and falls back when empty or invalid", async () => {
    insertSimpleJob("job-facet-1");
    const db = getDb(env.DB);

    // Empty facet_snapshots -> falls back to live queries (1 snapshot read + 6 live queries).
    const beforeFallback = mock.prepareCount();
    const liveFacets = await getJobFacets(db);
    expect(liveFacets.totalActive).toBe(1);
    expect(mock.prepareCount() - beforeFallback).toBe(7);

    // Refresh populates id=1; subsequent reads take exactly 1 prepare.
    const refreshed = await refreshFacetSnapshot(db);
    expect(refreshed?.totalActive).toBe(1);

    const beforeSnapshot = mock.prepareCount();
    const snapFacets = await getJobFacets(db);
    expect(mock.prepareCount() - beforeSnapshot).toBe(1);
    expect(snapFacets).toEqual(liveFacets);

    // Malformed snapshot JSON falls back cleanly.
    mock.raw
      .prepare("UPDATE facet_snapshots SET snapshot_json = ? WHERE id = 1")
      .run("{broken");
    const recovered = await getJobFacets(db);
    expect(recovered.totalActive).toBe(1);
  });

  it("applyIngestBatch with jobs only does not refresh facet_snapshots", async () => {
    insertSimpleJob("job-nosnap-1");
    const db = getDb(env.DB);

    await applyIngestBatch(
      db,
      ingestPayloadSchema.parse({
        jobs: [
          {
            id: "job-nosnap-2",
            content_hash: "hash-nosnap-2",
            source: "greenhouse",
            company: "Acme",
            title: "Backend Engineer",
            apply_url: "https://example.com/apply/nosnap-2",
            posted_at: "2026-12-01T00:00:00.000Z",
            first_seen_at: "2026-12-01T00:00:00.000Z",
            last_seen_at: "2026-12-01T00:00:00.000Z",
          },
        ],
      }),
    );

    const countRow = mock.raw
      .prepare("SELECT COUNT(*) AS n FROM facet_snapshots")
      .get() as { n: number };
    expect(countRow.n).toBe(0);
  });

  it("applyIngestBatch with facet_snapshot writes it directly without scanning jobs", async () => {
    insertSimpleJob("job-fsnap-1");
    const db = getDb(env.DB);

    const facetSnapshot = {
      totalActive: 7,
      workModes: [{ value: "remote", count: 7 }],
      roleCategories: [],
      regions: [],
      experienceLevels: [],
      sources: [],
      topTags: ["rust"],
      tagCounts: { rust: 7 },
    };

    await applyIngestBatch(
      db,
      ingestPayloadSchema.parse({ facet_snapshot: facetSnapshot }),
    );

    const row = mock.raw
      .prepare("SELECT snapshot_json, updated_at FROM facet_snapshots WHERE id = 1")
      .get() as { snapshot_json: string; updated_at: string };
    expect(row.updated_at).toBeTruthy();
    expect(JSON.parse(row.snapshot_json)).toEqual(facetSnapshot);

    // No live facet aggregation (GROUP BY / tags_text scans) should have run.
    const groupByQueries = mock.preparedSqls.filter((sql) =>
      /group by/i.test(sql),
    );
    expect(groupByQueries).toHaveLength(0);
  });

  it("applyIngestBatch with run and no facet_snapshot refreshes once via end-of-run fallback", async () => {
    insertSimpleJob("job-runsnap-1");
    const db = getDb(env.DB);

    const before = mock.prepareCount();
    await applyIngestBatch(
      db,
      ingestPayloadSchema.parse({
        run: { started_at: "2026-12-01T00:00:00.000Z" },
      }),
    );
    // run insert (1) + snapshot upsert (1) + 6 live facet queries
    expect(mock.prepareCount() - before).toBe(8);

    const row = mock.raw
      .prepare("SELECT snapshot_json FROM facet_snapshots WHERE id = 1")
      .get() as { snapshot_json: string };
    const facets = JSON.parse(row.snapshot_json) as { totalActive: number };
    expect(facets.totalActive).toBe(1);
  });

  it("applyIngestBatch populates geo_scope/salary_usd_max and does not refresh facet_snapshots for jobs-only payloads", async () => {
    const db = getDb(env.DB);

    const payload = ingestPayloadSchema.parse({
      jobs: [
        {
          id: "perf-geo-1",
          content_hash: "hash-geo-1",
          source: "greenhouse",
          company: "GeoCo",
          title: "Backend Engineer",
          apply_url: "https://example.com/jobs/geo-1",
          posted_at: "2026-12-01T00:00:00.000Z",
          first_seen_at: "2026-12-01T00:00:00.000Z",
          last_seen_at: "2026-12-02T00:00:00.000Z",
          role_category: "backend",
          tags: ["rust", "sqlite"],
          salary_min: 100_000,
          salary_max: 120_000,
          salary_currency: "GBP",
          intelligence_json: { geoScope: "remote_worldwide" },
        },
        {
          id: "perf-geo-2",
          content_hash: "hash-geo-2",
          source: "greenhouse",
          company: "UsOnlyCo",
          title: "Platform Engineer",
          apply_url: "https://example.com/jobs/geo-2",
          posted_at: "2026-12-01T00:00:00.000Z",
          first_seen_at: "2026-12-01T00:00:00.000Z",
          last_seen_at: "2026-12-02T00:00:00.000Z",
          role_category: "backend",
          salary_min: 90_000,
          salary_max: null,
          salary_currency: "EUR",
          intelligence_json: { geo_scope: "remote_us_only" },
        },
      ],
    });

    await applyIngestBatch(db, payload);

    const rows = mock.raw
      .prepare(
        "SELECT id, geo_scope, salary_usd_max FROM jobs ORDER BY id ASC",
      )
      .all() as Array<{
      id: string;
      geo_scope: string;
      salary_usd_max: number | null;
    }>;
    expect(rows).toEqual([
      { id: "perf-geo-1", geo_scope: "remote_worldwide", salary_usd_max: 150_000 },
      { id: "perf-geo-2", geo_scope: "remote_us_only", salary_usd_max: 97_200 },
    ]);

    // No snapshot row exists, so getJobFacets falls back to live facets
    // (1 snapshot read + 6 live queries).
    const beforeRead = mock.prepareCount();
    const facets = await getJobFacets(db);
    expect(mock.prepareCount() - beforeRead).toBe(7);
    expect(facets.totalActive).toBe(2);
    expect(facets.topTags).toEqual(["rust", "sqlite"]);

    // Insert an unbackfilled row with salary_usd_max IS NULL and verify salary_desc fallback.
    mock.raw
      .prepare(
        `INSERT INTO jobs (
          id, content_hash, source, company, title, role_category, apply_url,
          salary_min, salary_max, salary_currency, salary_usd_max,
          posted_at, first_seen_at, last_seen_at, is_active
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      )
      .run(
        "perf-legacy-sal",
        "hash-legacy-sal",
        "greenhouse",
        "LegacyCo",
        "Staff Engineer",
        "backend",
        "https://example.com/jobs/legacy-sal",
        200_000,
        250_000,
        "USD",
        null,
        "2026-12-01T00:00:00.000Z",
        "2026-12-01T00:00:00.000Z",
        "2026-12-02T00:00:00.000Z",
      );

    const sorted = await queryJobs(
      db,
      parseJobsQuery(new URLSearchParams("sort=salary_desc")),
    );
    expect(sorted.jobs.map((job) => job.id)).toEqual([
      "perf-legacy-sal",
      "perf-geo-1",
      "perf-geo-2",
    ]);

    // India-scoped query excludes geo_scope='remote_us_only'.
    const indiaPage = await queryJobs(
      db,
      parseJobsQuery(new URLSearchParams("country=IN")),
    );
    expect(indiaPage.jobs.map((job) => job.id)).not.toContain("perf-geo-2");
    expect(indiaPage.jobs.map((job) => job.id)).toContain("perf-geo-1");

    // Zero-mutation ingest (no jobs, expire_ids, run, facet_snapshot) does not create a snapshot row.
    await applyIngestBatch(
      db,
      ingestPayloadSchema.parse({ jobs: [], expire_ids: [] }),
    );
    const zeroMutationCount = mock.raw
      .prepare("SELECT COUNT(*) AS n FROM facet_snapshots")
      .get() as { n: number };
    expect(zeroMutationCount.n).toBe(0);

    // Expiring jobs without a run still does not create a snapshot row.
    await applyIngestBatch(
      db,
      ingestPayloadSchema.parse({
        jobs: [],
        expire_ids: ["perf-geo-2", "perf-legacy-sal"],
      }),
    );
    const expireCount = mock.raw
      .prepare("SELECT COUNT(*) AS n FROM facet_snapshots")
      .get() as { n: number };
    expect(expireCount.n).toBe(0);

    // Expiring jobs with a run triggers the end-of-run fallback refresh.
    await applyIngestBatch(
      db,
      ingestPayloadSchema.parse({
        jobs: [],
        expire_ids: ["perf-geo-2", "perf-legacy-sal"],
        run: { started_at: "2026-12-01T00:00:00.000Z" },
      }),
    );
    const beforeSnapshotRead = mock.prepareCount();
    const updatedSnapshot = await getJobFacets(db);
    expect(mock.prepareCount() - beforeSnapshotRead).toBe(1);
    expect(updatedSnapshot.totalActive).toBe(1);
  });
});
