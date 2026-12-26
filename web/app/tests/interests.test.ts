import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { and } from "drizzle-orm";
import { getDb } from "../db/queries";
import { jobs, type JobRow } from "../db/schema";
import {
  buildInterestFilterConditions,
  buildInterestSummary,
  buildOrFtsQuery,
  emptyUserInterests,
  findInterestRecommendationsForUser,
  findRecommendedJobsForUser,
  hasConfiguredInterests,
  loadUserInterests,
  loadUserSavedJobs,
  markInterestsChecked,
  normalizeUserInterests,
  saveUserInterests,
  scoreJobAgainstInterests,
  type UserInterests,
} from "../lib/interests";
import { emptyRadarFilters, normalizeFilters } from "../lib/radars";
import { createD1Mock, type D1Mock } from "./d1Mock";

const FIXED_NOW = Date.parse("2026-06-01T12:00:00.000Z");
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function isoAt(base: number, msAgo: number): string {
  return new Date(base - msAgo).toISOString();
}

function makeJob(overrides: Partial<JobRow> = {}): JobRow {
  return {
    id: "job-1",
    contentHash: "hash-job-1",
    source: "greenhouse",
    externalId: "",
    company: "Acme",
    companySlug: "acme",
    title: "Senior Backend Engineer",
    location: "Remote",
    workMode: "remote",
    region: "global",
    roleCategory: "backend",
    experienceLevel: "senior",
    tagsJson: JSON.stringify(["typescript", "rust"]),
    tagsText: "typescript rust",
    salaryMin: 120_000,
    salaryMax: 180_000,
    salaryCurrency: "USD",
    applyUrl: "https://example.com/apply/job-1",
    sourceUrl: "",
    descriptionSnippet: "Build distributed systems",
    descriptionHtml: "",
    descriptionKey: "",
    postedAt: isoAt(FIXED_NOW, 31 * DAY_MS),
    firstSeenAt: isoAt(FIXED_NOW, 30 * DAY_MS),
    lastSeenAt: isoAt(FIXED_NOW, 30 * DAY_MS),
    isActive: true,
    canonicalKey: "",
    yearsMin: null,
    yearsMax: null,
    qualityScore: 70,
    intelligenceJson: "{}",
    geoScope: "",
    salaryUsdMax: null,
    ...overrides,
  };
}

function interestsOf(overrides: Partial<UserInterests> = {}): UserInterests {
  return {
    ...emptyUserInterests(),
    ...overrides,
  };
}

function createSeededMock(): D1Mock {
  return createD1Mock();
}

interface JobSeed {
  id: string;
  company: string;
  title?: string;
  roleCategory?: string;
  workMode?: string;
  region?: string;
  experienceLevel?: string;
  tags?: string[];
  salaryMin?: number | null;
  salaryMax?: number | null;
  firstSeenAt: string;
  postedAt?: string;
  isActive?: boolean;
  intelligenceJson?: string;
}

function insertJob(mock: D1Mock, seed: JobSeed): void {
  const tags = seed.tags ?? [];
  const hasSalary = seed.salaryMin != null || seed.salaryMax != null;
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
      seed.workMode ?? "remote",
      seed.region ?? "global",
      seed.roleCategory ?? "backend",
      seed.experienceLevel ?? "mid",
      JSON.stringify(tags),
      tags.join(" "),
      seed.salaryMin ?? null,
      seed.salaryMax ?? null,
      hasSalary ? "USD" : null,
      `https://example.com/apply/${seed.id}`,
      "",
      "",
      "",
      seed.postedAt ?? seed.firstSeenAt,
      seed.firstSeenAt,
      seed.firstSeenAt,
      seed.isActive === false ? 0 : 1,
      seed.intelligenceJson ?? "{}",
    );
}

function insertUser(mock: D1Mock, id: string): void {
  const now = new Date().toISOString();
  mock.raw
    .prepare(
      `INSERT INTO users (id, email, created_at, updated_at, last_login_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(id, `${id}@example.com`, now, now, now);
}

function insertState(
  mock: D1Mock,
  userId: string,
  jobId: string,
  state: string,
  updatedAt: string,
): void {
  mock.raw
    .prepare(
      `INSERT INTO user_job_states (user_id, job_id, state, updated_at)
       VALUES (?, ?, ?, ?)`,
    )
    .run(userId, jobId, state, updatedAt);
}

function makeEnv(mock: D1Mock): Env {
  return { DB: mock.d1 } as unknown as Env;
}

describe("user interest normalization", () => {
  it("returns a fully empty shape for missing input", () => {
    expect(normalizeUserInterests(null)).toEqual(emptyUserInterests());
    expect(normalizeUserInterests({})).toEqual(emptyUserInterests());
    expect(normalizeUserInterests("nonsense")).toEqual(emptyUserInterests());
  });

  it("dedupes enum values and rejects unknown options", () => {
    const normalized = normalizeUserInterests({
      roles: ["backend", "backend", "not_a_role"],
      workModes: ["remote", "REMOTE", "onsite"],
      regions: ["india", "mars"],
      experienceLevels: ["senior", "senior", "wizard"],
    });

    expect(normalized.roles).toEqual(["backend"]);
    expect(normalized.workModes).toEqual(["remote", "onsite"]);
    expect(normalized.regions).toEqual(["india"]);
    expect(normalized.experienceLevels).toEqual(["senior"]);
  });

  it("lowercases and sanitizes skills and companies", () => {
    const normalized = normalizeUserInterests({
      skills: ["TypeScript", "typescript", "bad skill!", "c++", "Node.js"],
      companies: [" Acme ", "acme", "Big   Co", ""],
      salaryOnly: true,
      lastCheckedAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-02T00:00:00.000Z",
    });

    expect(normalized.skills).toEqual(["typescript", "c++", "node.js"]);
    expect(normalized.companies).toEqual(["acme", "big co"]);
    expect(normalized.salaryOnly).toBe(true);
    expect(normalized.lastCheckedAt).toBe("2026-05-01T00:00:00.000Z");
    expect(normalized.updatedAt).toBe("2026-05-02T00:00:00.000Z");
  });

  it("drops invalid timestamps and non-boolean salary flags", () => {
    const normalized = normalizeUserInterests({
      salaryOnly: "yes",
      lastCheckedAt: "not-a-date",
      updatedAt: "not-a-date",
    });

    expect(normalized.salaryOnly).toBe(false);
    expect(normalized.lastCheckedAt).toBeNull();
    expect(normalized.updatedAt).toBe("");
  });
});

describe("hasConfiguredInterests", () => {
  it("is false only for the empty shape", () => {
    expect(hasConfiguredInterests(emptyUserInterests())).toBe(false);
    expect(
      hasConfiguredInterests(interestsOf({ salaryOnly: true })),
    ).toBe(true);
    expect(hasConfiguredInterests(interestsOf({ skills: ["go"] }))).toBe(true);
    expect(
      hasConfiguredInterests(interestsOf({ companies: ["acme"] })),
    ).toBe(true);
    expect(
      hasConfiguredInterests(interestsOf({ excludedSkills: ["cobol"] })),
    ).toBe(true);
  });
});

describe("excluded skills", () => {
  it("normalizes excluded skills like skills", () => {
    const normalized = normalizeUserInterests({
      excludedSkills: ["COBOL", "cobol", " bad! ", "c++"],
    });
    expect(normalized.excludedSkills).toEqual(["cobol", "c++"]);
  });

  it("disqualifies a job whose tags include an excluded skill", () => {
    const result = scoreJobAgainstInterests(
      makeJob({
        tagsJson: JSON.stringify(["typescript", "cobol"]),
        tagsText: "typescript cobol",
      }),
      interestsOf({ skills: ["typescript"], excludedSkills: ["cobol"] }),
      { now: FIXED_NOW },
    );

    expect(result.score).toBe(0);
    expect(result.reasons).toEqual([]);
  });

  it("still scores a job without any excluded skill tags", () => {
    const result = scoreJobAgainstInterests(
      makeJob(),
      interestsOf({ skills: ["typescript"], excludedSkills: ["cobol"] }),
      { now: FIXED_NOW },
    );

    expect(result.score).toBe(8);
    expect(result.reasons).toEqual(["skills"]);
  });
});

describe("scoreJobAgainstInterests", () => {
  it("scores role, work mode, region and experience matches", () => {
    const result = scoreJobAgainstInterests(
      makeJob(),
      interestsOf({
        roles: ["backend"],
        workModes: ["remote"],
        regions: ["global"],
        experienceLevels: ["senior"],
      }),
      { now: FIXED_NOW },
    );

    expect(result.score).toBe(70);
    expect(result.reasons).toEqual([
      "role",
      "work_mode",
      "region",
      "experience",
    ]);
  });

  it("matches skills against tags and title tokens", () => {
    const result = scoreJobAgainstInterests(
      makeJob(),
      interestsOf({ skills: ["typescript", "kubernetes"] }),
      { now: FIXED_NOW },
    );

    expect(result.score).toBe(8);
    expect(result.reasons).toEqual(["skills"]);
  });

  it("matches watched companies case-insensitively", () => {
    const result = scoreJobAgainstInterests(
      makeJob(),
      interestsOf({ companies: ["acme"] }),
      { now: FIXED_NOW },
    );

    expect(result.score).toBe(20);
    expect(result.reasons).toEqual(["company"]);
  });

  it("disqualifies jobs without salary when salaryOnly is set", () => {
    const interests = interestsOf({
      roles: ["backend"],
      salaryOnly: true,
    });

    const withSalary = scoreJobAgainstInterests(makeJob(), interests, {
      now: FIXED_NOW,
    });
    const withoutSalary = scoreJobAgainstInterests(
      makeJob({ salaryMin: null, salaryMax: null }),
      interests,
      { now: FIXED_NOW },
    );

    expect(withSalary.score).toBe(30);
    expect(withoutSalary.score).toBe(0);
  });

  it("matches custom user radars and reports their names", () => {
    const result = scoreJobAgainstInterests(
      makeJob(),
      interestsOf({ roles: ["backend"] }),
      {
        now: FIXED_NOW,
        radars: [
          {
            id: "radar-1",
            name: "Remote Rust",
            builtin: false,
            createdAt: isoAt(FIXED_NOW, 0),
            filters: {
              ...emptyRadarFilters(),
              mode: "remote",
              tags: ["rust"],
            },
          },
        ],
      },
    );

    expect(result.score).toBe(30 + 12);
    expect(result.reasons).toEqual(["role", "radar:Remote Rust"]);
  });

  it("flags discoveries first seen within 48 hours", () => {
    const interests = interestsOf({ roles: ["backend"] });
    const exactly48 = scoreJobAgainstInterests(
      makeJob({ firstSeenAt: isoAt(FIXED_NOW, 48 * HOUR_MS) }),
      interests,
      { now: FIXED_NOW },
    );
    const older = scoreJobAgainstInterests(
      makeJob({ firstSeenAt: isoAt(FIXED_NOW, 48 * HOUR_MS + 1) }),
      interests,
      { now: FIXED_NOW },
    );

    expect(exactly48.isNewDiscovery).toBe(true);
    expect(exactly48.score).toBe(30 + 6);
    expect(older.isNewDiscovery).toBe(false);
    expect(older.score).toBe(30);
  });

  it("flags companies first seen within 7 days", () => {
    const interests = interestsOf({ roles: ["backend"] });
    const fresh = scoreJobAgainstInterests(makeJob(), interests, {
      now: FIXED_NOW,
      companyFirstSeenAt: isoAt(FIXED_NOW, 7 * DAY_MS),
    });
    const stale = scoreJobAgainstInterests(makeJob(), interests, {
      now: FIXED_NOW,
      companyFirstSeenAt: isoAt(FIXED_NOW, 7 * DAY_MS + 1),
    });

    expect(fresh.isNewCompany).toBe(true);
    expect(fresh.score).toBe(30 + 4);
    expect(stale.isNewCompany).toBe(false);
    expect(stale.score).toBe(30);
  });

  it("flags jobs newer than the last interests check", () => {
    const interests = interestsOf({
      roles: ["backend"],
      lastCheckedAt: isoAt(FIXED_NOW, 31 * DAY_MS),
    });
    const fresh = scoreJobAgainstInterests(makeJob(), interests, {
      now: FIXED_NOW,
    });
    const seen = scoreJobAgainstInterests(makeJob(), interests, {
      now: FIXED_NOW,
      lastCheckedAt: isoAt(FIXED_NOW, 29 * DAY_MS),
    });

    expect(fresh.isNewSinceCheck).toBe(true);
    expect(fresh.score).toBe(30 + 5);
    expect(seen.isNewSinceCheck).toBe(false);
    expect(seen.score).toBe(30);
  });

  it("returns zero for jobs that match nothing", () => {
    const result = scoreJobAgainstInterests(
      makeJob({
        firstSeenAt: isoAt(FIXED_NOW, 30 * DAY_MS),
        company: "Other",
        companySlug: "other",
        roleCategory: "other",
        workMode: "onsite",
        tagsJson: "[]",
        tagsText: "",
      }),
      interestsOf({ roles: ["backend"], skills: ["typescript"] }),
      { now: FIXED_NOW },
    );

    expect(result.score).toBe(0);
    expect(result.reasons).toEqual([]);
    expect(result.isNewDiscovery).toBe(false);
  });
});

describe("user interest persistence", () => {
  let mock: D1Mock;
  let env: Env;

  beforeEach(() => {
    mock = createSeededMock();
    env = makeEnv(mock);
  });

  afterEach(() => {
    mock.close();
  });

  it("loads empty interests when no row exists", async () => {
    insertUser(mock, "user-1");
    await expect(loadUserInterests(env, "user-1")).resolves.toEqual(
      emptyUserInterests(),
    );
  });

  it("saves, normalizes and reloads interests", async () => {
    insertUser(mock, "user-1");

    const saved = await saveUserInterests(env, "user-1", {
      roles: ["backend", "backend"],
      skills: ["TypeScript"],
      companies: ["Acme"],
      salaryOnly: true,
    });

    expect(saved.roles).toEqual(["backend"]);
    expect(saved.skills).toEqual(["typescript"]);
    expect(saved.companies).toEqual(["acme"]);

    const loaded = await loadUserInterests(env, "user-1");
    expect(loaded.roles).toEqual(["backend"]);
    expect(loaded.salaryOnly).toBe(true);
    expect(loaded.lastCheckedAt).toBeNull();
  });

  it("persists excludedSkills through save and load", async () => {
    insertUser(mock, "user-1");

    const saved = await saveUserInterests(env, "user-1", {
      excludedSkills: ["COBOL", "cobol", "legacy"],
    });

    expect(saved.excludedSkills).toEqual(["cobol", "legacy"]);

    const loaded = await loadUserInterests(env, "user-1");
    expect(loaded.excludedSkills).toEqual(["cobol", "legacy"]);
  });

  it("preserves the last checked timestamp on save and updates it on check", async () => {
    insertUser(mock, "user-1");
    await saveUserInterests(env, "user-1", {
      roles: ["backend"],
      lastCheckedAt: "2026-05-01T00:00:00.000Z",
    });

    const preserved = await saveUserInterests(env, "user-1", {
      roles: ["frontend"],
    });
    expect(preserved.lastCheckedAt).toBe("2026-05-01T00:00:00.000Z");

    const checkedAt = await markInterestsChecked(env, "user-1");
    expect(checkedAt).not.toBe("2026-05-01T00:00:00.000Z");
    await expect(loadUserInterests(env, "user-1")).resolves.toMatchObject({
      lastCheckedAt: checkedAt,
      roles: ["frontend"],
    });
  });
});

describe("loadUserSavedJobs", () => {
  let mock: D1Mock;
  let env: Env;

  beforeEach(() => {
    mock = createSeededMock();
    env = makeEnv(mock);
    insertUser(mock, "user-1");
  });

  afterEach(() => {
    mock.close();
  });

  it("joins saved states with jobs ordered by most recently saved", async () => {
    insertJob(mock, {
      id: "job-a",
      company: "Acme",
      firstSeenAt: "2026-05-01T00:00:00.000Z",
    });
    insertJob(mock, {
      id: "job-b",
      company: "Beta",
      firstSeenAt: "2026-05-02T00:00:00.000Z",
    });
    insertJob(mock, {
      id: "job-hidden",
      company: "Gamma",
      firstSeenAt: "2026-05-03T00:00:00.000Z",
    });

    insertState(mock, "user-1", "job-a", "saved", "2026-05-04T00:00:00.000Z");
    insertState(mock, "user-1", "job-b", "saved", "2026-05-05T00:00:00.000Z");
    insertState(
      mock,
      "user-1",
      "job-hidden",
      "hidden",
      "2026-05-06T00:00:00.000Z",
    );

    const saved = await loadUserSavedJobs(env, "user-1");
    expect(saved.map((entry) => entry.job.id)).toEqual(["job-b", "job-a"]);
    expect(saved[0]?.savedAt).toBe("2026-05-05T00:00:00.000Z");
    expect(saved[1]?.job.company).toBe("Acme");
  });

  it("ignores saved states that no longer reference a job", async () => {
    insertJob(mock, {
      id: "job-a",
      company: "Acme",
      firstSeenAt: "2026-05-01T00:00:00.000Z",
    });
    insertState(mock, "user-1", "job-a", "saved", "2026-05-04T00:00:00.000Z");
    insertState(
      mock,
      "user-1",
      "job-missing",
      "saved",
      "2026-05-05T00:00:00.000Z",
    );

    const saved = await loadUserSavedJobs(env, "user-1");
    expect(saved.map((entry) => entry.job.id)).toEqual(["job-a"]);
  });
});

describe("findRecommendedJobsForUser", () => {
  let mock: D1Mock;
  let env: Env;
  const now = Date.now();
  const isoAgo = (msAgo: number) => isoAt(now, msAgo);

  beforeEach(() => {
    mock = createSeededMock();
    env = makeEnv(mock);
    insertUser(mock, "user-1");
  });

  afterEach(() => {
    mock.close();
  });

  it("returns no recommendations without configured interests", async () => {
    insertJob(mock, {
      id: "job-a",
      company: "Acme",
      firstSeenAt: isoAgo(HOUR_MS),
    });

    await expect(findRecommendedJobsForUser(env, "user-1")).resolves.toEqual(
      [],
    );
  });

  it("ranks matches while excluding hidden and unrelated jobs", async () => {
    insertJob(mock, {
      id: "job-new",
      company: "Acme",
      roleCategory: "backend",
      tags: ["typescript"],
      salaryMin: 100_000,
      firstSeenAt: isoAgo(HOUR_MS),
    });
    insertJob(mock, {
      id: "job-old",
      company: "Acme",
      roleCategory: "backend",
      tags: ["typescript"],
      salaryMin: 100_000,
      firstSeenAt: isoAgo(10 * DAY_MS),
    });
    insertJob(mock, {
      id: "job-hidden",
      company: "Acme",
      roleCategory: "backend",
      tags: ["typescript"],
      salaryMin: 100_000,
      firstSeenAt: isoAgo(30 * 60 * 1000),
    });
    insertJob(mock, {
      id: "job-unmatched",
      company: "Other Co",
      roleCategory: "frontend",
      workMode: "onsite",
      tags: ["python"],
      firstSeenAt: isoAgo(2 * HOUR_MS),
    });
    insertJob(mock, {
      id: "job-fts",
      company: "Rust Co",
      roleCategory: "other",
      tags: ["rust"],
      firstSeenAt: isoAgo(3 * HOUR_MS),
    });

    insertState(
      mock,
      "user-1",
      "job-hidden",
      "hidden",
      isoAgo(10 * 60 * 1000),
    );

    await saveUserInterests(env, "user-1", {
      roles: ["backend"],
      skills: ["typescript", "rust"],
      companies: ["acme"],
      lastCheckedAt: isoAgo(2 * HOUR_MS),
    });

    const recommended = await findRecommendedJobsForUser(env, "user-1");

    const ids = recommended.map((entry) => entry.job.id);
    expect(ids).not.toContain("job-hidden");
    expect(ids.slice(0, 2)).toEqual(["job-new", "job-old"]);
    expect(recommended[0]?.isNewSinceCheck).toBe(true);
    expect(recommended[0]?.reasons).toContain("company");
    expect(recommended[0]?.reasons).toContain(
      "Matched skill: typescript",
    );
    expect(recommended[0]?.score).toBe(recommended[0]?.components?.finalScore);
  });

  it("surfaces geoEligibility, components, and missingRequirements on recommended jobs", async () => {
    insertJob(mock, {
      id: "job-geo-unknown",
      company: "Acme",
      roleCategory: "backend",
      workMode: "remote",
      region: "india",
      tags: ["typescript"],
      salaryMin: 100_000,
      firstSeenAt: isoAgo(HOUR_MS),
      intelligenceJson: JSON.stringify({
        geoScope: "remote_unknown",
        eligibleCountries: [],
      }),
    });

    await saveUserInterests(env, "user-1", {
      roles: ["backend"],
      workModes: ["remote"],
      regions: ["india"],
      skills: ["typescript"],
      lastCheckedAt: isoAgo(2 * HOUR_MS),
    });

    const recommended = await findRecommendedJobsForUser(env, "user-1");
    const entry = recommended.find((e) => e.job.id === "job-geo-unknown");
    expect(entry).toBeDefined();
    expect(entry?.geoEligibility).toBe("uncertain");
    expect(entry?.eligibilityStatus).toBe("uncertain");
    expect(entry?.components).toBeDefined();
    expect(entry!.components!.finalScore).toBeGreaterThan(0);
    expect(entry!.components!.finalScore).toBeLessThanOrEqual(entry!.score);
    expect(entry?.missingRequirements).toEqual([]);
  });

  it("uses the FTS index to reach matching jobs outside the recent window", async () => {
    for (let index = 0; index < 100; index += 1) {
      insertJob(mock, {
        id: `job-filler-${index}`,
        company: `Filler ${index}`,
        roleCategory: "other",
        tags: ["filler"],
        firstSeenAt: isoAgo(index * 60 * 1000),
      });
    }
    insertJob(mock, {
      id: "job-rust",
      company: "Rust Works",
      roleCategory: "other",
      tags: ["rust"],
      firstSeenAt: isoAgo(365 * DAY_MS),
    });

    await saveUserInterests(env, "user-1", {
      roles: ["other"],
      skills: ["rust"],
    });

    const recommended = await findRecommendedJobsForUser(env, "user-1");
    expect(recommended[0]?.job.id).toBe("job-rust");
  });

  it("ranks higher scores ahead when neither is new since the last check", async () => {
    insertJob(mock, {
      id: "job-strong",
      company: "Acme",
      roleCategory: "backend",
      tags: ["typescript"],
      firstSeenAt: isoAgo(20 * DAY_MS),
    });
    insertJob(mock, {
      id: "job-weak",
      company: "Other Co",
      roleCategory: "other",
      tags: ["rust"],
      firstSeenAt: isoAgo(20 * DAY_MS),
    });

    await saveUserInterests(env, "user-1", {
      roles: ["backend"],
      skills: ["typescript", "rust"],
      lastCheckedAt: isoAgo(1 * DAY_MS),
    });

    const recommended = await findRecommendedJobsForUser(env, "user-1");
    expect(recommended[0]?.job.id).toBe("job-strong");
    expect(recommended[0]?.score).toBeGreaterThan(recommended[1]?.score ?? 0);
  });
});

describe("buildOrFtsQuery", () => {
  it("joins sanitized skill clauses with OR", () => {
    expect(buildOrFtsQuery(["typescript", "rust"])).toBe(
      `"typescript" OR "rust"`,
    );
  });

  it("dedupes repeated skills", () => {
    expect(buildOrFtsQuery(["go", "go"])).toBe(`"go"`);
  });

  it("wraps multi-token skill clauses in parentheses", () => {
    expect(buildOrFtsQuery(["web development", "go"])).toBe(
      `("web" AND "development") OR "go"`,
    );
  });

  it("caps the clause count at 25", () => {
    const skills = Array.from({ length: 30 }, (_, index) => `skill-${index}`);
    expect(buildOrFtsQuery(skills).split(" OR ")).toHaveLength(25);
  });

  it("returns an empty string when there are no usable skills", () => {
    expect(buildOrFtsQuery([])).toBe("");
  });
});

describe("buildInterestFilterConditions", () => {
  it("returns no conditions without configured interests", () => {
    expect(buildInterestFilterConditions(emptyUserInterests())).toEqual([]);
  });

  it("builds one condition per non-empty dimension", () => {
    const conditions = buildInterestFilterConditions(
      interestsOf({
        roles: ["backend"],
        workModes: ["remote"],
        regions: ["global"],
        experienceLevels: ["senior"],
        salaryOnly: true,
        skills: ["typescript"],
        companies: ["acme"],
      }),
    );
    expect(conditions).toHaveLength(7);
  });

  it("adds a NOT IN FTS condition for excluded skills", () => {
    const conditions = buildInterestFilterConditions(
      interestsOf({ excludedSkills: ["cobol", "go"] }),
    );
    expect(conditions).toHaveLength(1);
  });

  it("uses IN on lower(company)/lower(company_slug) and caps bound params safely", () => {
    const mock = createD1Mock();
    try {
      const db = getDb(mock.d1);
      const companies = Array.from({ length: 50 }, (_, i) => `company-${i}`);
      const conditions = buildInterestFilterConditions(
        interestsOf({ companies }),
      );
      expect(conditions).toHaveLength(1);
      const compiled = db
        .select({ id: jobs.id })
        .from(jobs)
        .where(and(...conditions))
        .toSQL();
      expect(compiled.sql.toLowerCase()).toContain("in (");
      expect(compiled.params.length).toBeLessThan(90);
      expect(compiled.params.length).toBe(40);
    } finally {
      mock.close();
    }
  });
});

describe("buildInterestSummary", () => {
  it("summarizes configured dimensions", () => {
    expect(
      buildInterestSummary(
        interestsOf({
          roles: ["backend"],
          workModes: ["remote"],
          regions: ["india"],
          experienceLevels: ["senior"],
          skills: ["go"],
          companies: ["acme"],
          salaryOnly: true,
        }),
      ),
    ).toBe(
      "roles: backend · modes: remote · regions: india · exp: senior · skills: go · companies: acme · salary only",
    );
  });

  it("returns an empty string without configured interests", () => {
    expect(buildInterestSummary(emptyUserInterests())).toBe("");
  });

  it("appends without for excluded skills", () => {
    expect(
      buildInterestSummary(interestsOf({ excludedSkills: ["cobol", "go"] })),
    ).toBe("without: cobol, go");
  });
});

describe("strict interest filtering", () => {
  it("requires every configured dimension to match", () => {
    const result = scoreJobAgainstInterests(
      makeJob(),
      interestsOf({
        roles: ["backend"],
        workModes: ["hybrid"],
      }),
      { now: FIXED_NOW },
    );

    expect(result.score).toBe(0);
    expect(result.reasons).toEqual([]);
  });

  it("accepts a job when every configured dimension matches", () => {
    const result = scoreJobAgainstInterests(
      makeJob(),
      interestsOf({
        roles: ["backend"],
        workModes: ["remote"],
        regions: ["global"],
        experienceLevels: ["senior"],
      }),
      { now: FIXED_NOW },
    );

    expect(result.score).toBe(70);
    expect(result.reasons).toEqual([
      "role",
      "work_mode",
      "region",
      "experience",
    ]);
  });

  it("treats multi-select dimensions as OR", () => {
    const result = scoreJobAgainstInterests(
      makeJob(),
      interestsOf({ roles: ["frontend", "backend"] }),
      { now: FIXED_NOW },
    );

    expect(result.score).toBe(30);
    expect(result.reasons).toEqual(["role"]);
  });

  it("requires at least one skill match when skills are configured", () => {
    const result = scoreJobAgainstInterests(
      makeJob(),
      interestsOf({ skills: ["kubernetes"] }),
      { now: FIXED_NOW },
    );

    expect(result.score).toBe(0);
    expect(result.reasons).toEqual([]);
  });

  it("matches companies case-insensitively via company or slug", () => {
    const result = scoreJobAgainstInterests(
      makeJob(),
      interestsOf({ companies: ["acme"] }),
      { now: FIXED_NOW },
    );

    expect(result.score).toBe(20);
    expect(result.reasons).toEqual(["company"]);
  });

  it("returns base when interests are not configured", () => {
    const result = scoreJobAgainstInterests(
      makeJob(),
      emptyUserInterests(),
      { now: FIXED_NOW },
    );

    expect(result.score).toBe(0);
    expect(result.reasons).toEqual([]);
  });
});

describe("findInterestRecommendationsForUser", () => {
  let mock: D1Mock;
  let env: Env;
  const now = Date.now();
  const isoAgo = (msAgo: number) => isoAt(now, msAgo);

  beforeEach(() => {
    mock = createSeededMock();
    env = makeEnv(mock);
    insertUser(mock, "user-1");
  });

  afterEach(() => {
    mock.close();
  });

  it("returns empty recommendations without configured interests", async () => {
    insertJob(mock, {
      id: "job-a",
      company: "Acme",
      firstSeenAt: isoAgo(HOUR_MS),
    });

    const result = await findInterestRecommendationsForUser(env, "user-1");
    expect(result).toEqual({ jobs: [], companies: [] });
  });

  it("groups matched jobs by company", async () => {
    insertJob(mock, {
      id: "job-1",
      company: "Acme",
      roleCategory: "backend",
      firstSeenAt: isoAgo(DAY_MS),
    });
    insertJob(mock, {
      id: "job-2",
      company: "Acme",
      roleCategory: "backend",
      firstSeenAt: isoAgo(2 * DAY_MS),
    });
    insertJob(mock, {
      id: "job-3",
      company: "Globex",
      roleCategory: "backend",
      firstSeenAt: isoAgo(3 * DAY_MS),
    });

    await saveUserInterests(env, "user-1", {
      roles: ["backend"],
      companies: ["acme", "globex"],
    });

    const result = await findInterestRecommendationsForUser(env, "user-1");

    expect(result.jobs.map((entry) => entry.job.id)).toHaveLength(3);
    expect(result.companies).toHaveLength(2);
    expect(result.companies[0]?.company).toBe("Acme");
    expect(result.companies[0]?.matchCount).toBe(2);
    expect(result.companies[0]?.isWatched).toBe(true);
    expect(result.companies[0]?.companySlug).toBe("acme");
    expect(result.companies[0]?.topScore).toBeGreaterThan(0);
    expect(result.companies[0]?.sampleJobs).toHaveLength(2);
    expect(result.companies[1]?.company).toBe("Globex");
    expect(result.companies[1]?.isWatched).toBe(true);
  });

  it("reaches matching jobs beyond the top 100 recent window", async () => {
    for (let index = 0; index < 100; index += 1) {
      insertJob(mock, {
        id: `job-filler-${index}`,
        company: `Filler ${index}`,
        roleCategory: "other",
        firstSeenAt: isoAgo(index * 60 * 1000),
      });
    }
    insertJob(mock, {
      id: "job-match",
      company: "Match Co",
      roleCategory: "backend",
      firstSeenAt: isoAgo(365 * DAY_MS),
    });

    await saveUserInterests(env, "user-1", { roles: ["backend"] });

    const result = await findInterestRecommendationsForUser(env, "user-1");
    expect(result.jobs.map((entry) => entry.job.id)).toContain("job-match");
    const matchEntry = result.jobs.find((entry) => entry.job.id === "job-match");
    expect(matchEntry!.score).toBeGreaterThan(
      result.jobs.find((entry) => entry.job.id === "job-filler-0")?.score ?? 0,
    );
  });

  it("ranks role+skill matches ahead of FTS-only matches without hard-filtering roles", async () => {
    insertJob(mock, {
      id: "job-bad",
      company: "Bad Co",
      roleCategory: "frontend",
      tags: ["rust"],
      firstSeenAt: isoAgo(2 * DAY_MS),
    });
    insertJob(mock, {
      id: "job-good",
      company: "Good Co",
      roleCategory: "backend",
      tags: ["rust"],
      firstSeenAt: isoAgo(2 * DAY_MS),
    });

    await saveUserInterests(env, "user-1", {
      roles: ["backend"],
      skills: ["rust"],
    });

    const result = await findInterestRecommendationsForUser(env, "user-1");
    expect(result.jobs[0]?.job.id).toBe("job-good");
    expect(result.jobs[0]!.score).toBeGreaterThan(result.jobs[1]!.score);
    expect(result.jobs[0]!.score).toBe(result.jobs[0]!.components?.finalScore);
  });

  it("keeps entry.score === components.finalScore even with watched-company and radar boosts", async () => {
    insertJob(mock, {
      id: "job-boosted",
      company: "Acme",
      roleCategory: "backend",
      workMode: "remote",
      region: "india",
      tags: ["typescript"],
      firstSeenAt: isoAgo(HOUR_MS),
    });

    await saveUserInterests(env, "user-1", {
      roles: ["backend"],
      workModes: ["remote"],
      regions: ["india"],
      skills: ["typescript"],
      learningSkills: ["kubernetes"],
      skillProficiencies: { typescript: "familiar" },
      companies: ["acme"],
      lastCheckedAt: isoAgo(2 * HOUR_MS),
    });

    const loaded = await loadUserInterests(env, "user-1");
    expect(loaded.learningSkills).toEqual(["kubernetes"]);
    expect(loaded.skillProficiencies).toEqual({ typescript: "familiar" });

    const result = await findInterestRecommendationsForUser(env, "user-1", {
      radars: [
        {
          id: "r-1",
          name: "TS",
          filters: normalizeFilters({ tags: ["typescript"], tagMode: "any" }),
          builtin: false,
          createdAt: isoAgo(DAY_MS),
        },
      ],
    });
    const entry = result.jobs.find((j) => j.job.id === "job-boosted");
    expect(entry).toBeDefined();
    expect(entry!.score).toBe(entry!.components!.finalScore);
    expect(entry!.rankingScore).toBeGreaterThan(entry!.score);
  });

  it("does not over-filter unknown workMode, unspecified experience, or missing tags, and ranks uncertain geo below confirmed", async () => {
    insertJob(mock, {
      id: "job-confirmed",
      company: "Confirmed Co",
      roleCategory: "backend",
      workMode: "remote",
      region: "india",
      experienceLevel: "fresher",
      tags: ["typescript"],
      firstSeenAt: isoAgo(DAY_MS),
    });
    insertJob(mock, {
      id: "job-unknowns",
      company: "Unknowns Co",
      roleCategory: "backend",
      workMode: "unknown",
      region: "global",
      experienceLevel: "unspecified",
      tags: [],
      firstSeenAt: isoAgo(DAY_MS),
    });

    await saveUserInterests(env, "user-1", {
      roles: ["backend"],
      workModes: ["remote"],
      regions: ["india"],
      experienceLevels: ["internship", "entry"],
      skills: ["typescript"],
    });

    const result = await findInterestRecommendationsForUser(env, "user-1");
    const ids = result.jobs.map((e) => e.job.id);
    expect(ids).toContain("job-confirmed");
    expect(ids).toContain("job-unknowns");
    expect(ids.indexOf("job-confirmed")).toBeLessThan(ids.indexOf("job-unknowns"));
  });

  it("excludes jobs matching an excluded skill even when they match skills FTS", async () => {
    insertJob(mock, {
      id: "job-excluded",
      company: "Bad Co",
      roleCategory: "backend",
      tags: ["rust", "cobol"],
      firstSeenAt: isoAgo(2 * DAY_MS),
    });
    insertJob(mock, {
      id: "job-ok",
      company: "Good Co",
      roleCategory: "backend",
      tags: ["rust"],
      firstSeenAt: isoAgo(2 * DAY_MS),
    });

    await saveUserInterests(env, "user-1", {
      roles: ["backend"],
      skills: ["rust"],
      excludedSkills: ["cobol"],
    });

    const result = await findInterestRecommendationsForUser(env, "user-1");
    expect(result.jobs.map((entry) => entry.job.id)).toEqual(["job-ok"]);
  });
});

describe("findRecommendedJobsForUser delegation", () => {
  it("returns the jobs from findInterestRecommendationsForUser", async () => {
    const mock = createSeededMock();
    try {
      const env = makeEnv(mock);
      insertUser(mock, "user-1");
      insertJob(mock, {
        id: "job-1",
        company: "Acme",
        roleCategory: "backend",
        firstSeenAt: isoAt(Date.now(), HOUR_MS),
      });

      await saveUserInterests(env, "user-1", { roles: ["backend"] });

      const viaAlias = await findRecommendedJobsForUser(env, "user-1");
      const viaInterest = await findInterestRecommendationsForUser(
        env,
        "user-1",
      );

      expect(viaAlias.map((entry) => entry.job.id)).toEqual(
        viaInterest.jobs.map((entry) => entry.job.id),
      );
      expect(viaAlias).toHaveLength(1);
    } finally {
      mock.close();
    }
  });
});
