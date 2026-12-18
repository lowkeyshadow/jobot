import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getDb, countJobs, getJobFacets, buildJobsWhereConditions, queryJobs, jobMatchesQueryFilter } from "../db/queries";
import { parseJobsQuery, type JobsQueryInput } from "../lib/validation";
import { evaluateJobGeoEligibility } from "../lib/geo";
import { sanitizeTagFtsQuery, combineFtsQueries } from "../lib/fts";
import { normalizeTagAlias, validateTags, searchTagCatalog, getTagCategory } from "../lib/tagTaxonomy";
import { STARTER_RADARS, radarFiltersToSearchParams } from "../lib/radars";
import { createD1Mock, type D1Mock } from "./d1Mock";

function makeEnv(mock: D1Mock): Env {
  return { DB: mock.d1 } as unknown as Env;
}

function insertJob(
  mock: D1Mock,
  seed: {
    id: string;
    company: string;
    title?: string;
    workMode?: string;
    region?: string;
    roleCategory?: string;
    experienceLevel?: string;
    tags?: string[];
    salaryMin?: number | null;
    salaryMax?: number | null;
    salaryCurrency?: string | null;
    source?: string;
    postedAt?: string;
    firstSeenAt: string;
    isActive?: boolean;
    descriptionSnippet?: string;
    intelligenceJson?: string;
  },
): void {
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
      seed.source ?? "greenhouse",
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
      hasSalary ? (seed.salaryCurrency ?? "USD") : null,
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

describe("tagTaxonomy", () => {
  it("normalizes common aliases", () => {
    expect(normalizeTagAlias("node.js")).toBe("nodejs");
    expect(normalizeTagAlias("k8s")).toBe("kubernetes");
    expect(normalizeTagAlias("postgres")).toBe("postgresql");
    expect(normalizeTagAlias("c++")).toBe("cpp");
    expect(normalizeTagAlias("c#")).toBe("csharp");
    expect(normalizeTagAlias(".net")).toBe("dotnet");
    expect(normalizeTagAlias("react.js")).toBe("react");
    expect(normalizeTagAlias("next.js")).toBe("nextjs");
  });

  it("validates and deduplicates tags", () => {
    const tags = validateTags(["TypeScript", "typescript", "node.js", "invalid tag!", "go"], 20);
    expect(tags).toEqual(["typescript", "nodejs", "go"]);
  });

  it("searches tag catalog", () => {
    const results = searchTagCatalog("type", 5);
    expect(results).toContain("typescript");
    expect(results.length).toBeLessThanOrEqual(5);
  });

  it("returns tag category for known tags", () => {
    const cat = getTagCategory("typescript");
    expect(cat?.id).toBe("languages");
    const cat2 = getTagCategory("react");
    expect(cat2?.id).toBe("frontend");
    const cat3 = getTagCategory("kubernetes");
    expect(cat3?.id).toBe("infra");
  });
});

describe("fts tag queries", () => {
  it("builds AND query for tagMode=all", () => {
    const query = sanitizeTagFtsQuery(["typescript", "react"], "all");
    expect(query).toContain("tags_text");
    expect(query).toContain("AND");
  });

  it("builds OR query for tagMode=any", () => {
    const query = sanitizeTagFtsQuery(["typescript", "react"], "any");
    expect(query).toContain("tags_text");
    expect(query).toContain("OR");
  });

  it("returns empty for empty tags", () => {
    expect(sanitizeTagFtsQuery([], "all")).toBe("");
    expect(sanitizeTagFtsQuery([], "any")).toBe("");
  });

  it("combines FTS queries with AND", () => {
    const combined = combineFtsQueries('"foo"', '"bar"');
    expect(combined).toBe('("foo") AND ("bar")');
  });

  it("handles empty parts in combineFtsQueries", () => {
    expect(combineFtsQueries("", '"bar"')).toBe('"bar"');
    expect(combineFtsQueries('"foo"', "")).toBe('"foo"');
    expect(combineFtsQueries("", "")).toBe("");
  });
});

describe("validation multi-value parsing", () => {
  it("parses single mode as mode and modes", () => {
    const params = new URLSearchParams("mode=remote");
    const parsed = parseJobsQuery(params);
    expect(parsed.mode).toBe("remote");
    expect(parsed.modes).toEqual(["remote"]);
  });

  it("parses multiple modes", () => {
    const params = new URLSearchParams("modes=remote,hybrid");
    const parsed = parseJobsQuery(params);
    expect(parsed.mode).toBeUndefined();
    expect(parsed.modes).toEqual(["remote", "hybrid"]);
  });

  it("parses multiple roles", () => {
    const params = new URLSearchParams("roles=backend,frontend");
    const parsed = parseJobsQuery(params);
    expect(parsed.role).toBeUndefined();
    expect(parsed.roles).toEqual(["backend", "frontend"]);
  });

  it("parses multiple regions", () => {
    const params = new URLSearchParams("regions=us,eu");
    const parsed = parseJobsQuery(params);
    expect(parsed.region).toBeUndefined();
    expect(parsed.regions).toEqual(["us", "eu"]);
  });

  it("parses multiple experience levels", () => {
    const params = new URLSearchParams("exps=junior_mid,mid,senior");
    const parsed = parseJobsQuery(params);
    expect(parsed.exp).toBeUndefined();
    expect(parsed.exps).toEqual(["junior_mid", "mid", "senior"]);
  });

  it("parses multiple sources", () => {
    const params = new URLSearchParams("sources=greenhouse,lever");
    const parsed = parseJobsQuery(params);
    expect(parsed.source).toBeUndefined();
    expect(parsed.sources).toEqual(["greenhouse", "lever"]);
  });

  it("parses exclude_tags and not_tags", () => {
    const params1 = new URLSearchParams("exclude_tags=go,java");
    const parsed1 = parseJobsQuery(params1);
    expect(parsed1.excludeTags).toEqual(["go", "java"]);

    const params2 = new URLSearchParams("not_tags=go,java");
    const parsed2 = parseJobsQuery(params2);
    expect(parsed2.excludeTags).toEqual(["go", "java"]);
  });

  it("parses tag_mode", () => {
    const params1 = new URLSearchParams("tag_mode=any");
    const parsed1 = parseJobsQuery(params1);
    expect(parsed1.tagMode).toBe("any");

    const params2 = new URLSearchParams("tagMode=all");
    const parsed2 = parseJobsQuery(params2);
    expect(parsed2.tagMode).toBe("all");
  });

  it("parses min_salary", () => {
    const params1 = new URLSearchParams("min_salary=100000");
    const parsed1 = parseJobsQuery(params1);
    expect(parsed1.minSalary).toBe(100000);

    const params2 = new URLSearchParams("minSalary=120000");
    const parsed2 = parseJobsQuery(params2);
    expect(parsed2.minSalary).toBe(120000);
  });

  it("parses sort including salary_desc", () => {
    const params1 = new URLSearchParams("sort=salary_desc");
    const parsed1 = parseJobsQuery(params1);
    expect(parsed1.sort).toBe("salary_desc");

    const params2 = new URLSearchParams("sort=newest");
    const parsed2 = parseJobsQuery(params2);
    expect(parsed2.sort).toBe("newest");

    const params3 = new URLSearchParams("sort=remote_first");
    const parsed3 = parseJobsQuery(params3);
    expect(parsed3.sort).toBe("remote_first");
  });

  it("caps tags at 20 and excludeTags at 20", () => {
    const manyTags = Array.from({ length: 25 }, (_, i) => `tag${i}`).join(",");
    const params = new URLSearchParams(`tags=${manyTags}`);
    const parsed = parseJobsQuery(params);
    expect(parsed.tags.length).toBe(20);

    const manyExclude = Array.from({ length: 25 }, (_, i) => `extag${i}`).join(",");
    const params2 = new URLSearchParams(`exclude_tags=${manyExclude}`);
    const parsed2 = parseJobsQuery(params2);
    expect(parsed2.excludeTags?.length).toBe(20);
  });
});

describe("advanced filters integration", () => {
  let mock: D1Mock;
  let env: Env;

  beforeEach(() => {
    mock = createD1Mock();
    env = makeEnv(mock);
  });

  afterEach(() => {
    mock.close();
  });

  it("filters by multiple modes", async () => {
    const now = new Date().toISOString();
    insertJob(mock, { id: "job-1", company: "RemoteCo", workMode: "remote", firstSeenAt: now });
    insertJob(mock, { id: "job-2", company: "HybridCo", workMode: "hybrid", firstSeenAt: now });
    insertJob(mock, { id: "job-3", company: "OnsiteCo", workMode: "onsite", firstSeenAt: now });

    const db = getDb(env.DB);
    const input = parseJobsQuery(new URLSearchParams("modes=remote,hybrid"));
    const result = await queryJobs(db, input);

    expect(result.jobs.map((j: { id: string }) => j.id).sort()).toEqual(["job-1", "job-2"]);
  });

  it("filters by multiple roles", async () => {
    const now = new Date().toISOString();
    insertJob(mock, { id: "job-1", company: "BackendCo", roleCategory: "backend", firstSeenAt: now });
    insertJob(mock, { id: "job-2", company: "FrontendCo", roleCategory: "frontend", firstSeenAt: now });
    insertJob(mock, { id: "job-3", company: "MobileCo", roleCategory: "mobile", firstSeenAt: now });

    const db = getDb(env.DB);
    const input = parseJobsQuery(new URLSearchParams("roles=backend,frontend"));
    const result = await queryJobs(db, input);

    expect(result.jobs.map((j: { id: string }) => j.id).sort()).toEqual(["job-1", "job-2"]);
  });

  it("filters by multiple regions", async () => {
    const now = new Date().toISOString();
    insertJob(mock, { id: "job-1", company: "USCo", region: "us", firstSeenAt: now });
    insertJob(mock, { id: "job-2", company: "EUCo", region: "eu", firstSeenAt: now });
    insertJob(mock, { id: "job-3", company: "IndiaCo", region: "india", firstSeenAt: now });

    const db = getDb(env.DB);
    const input = parseJobsQuery(new URLSearchParams("regions=us,eu"));
    const result = await queryJobs(db, input);

    expect(result.jobs.map((j: { id: string }) => j.id).sort()).toEqual(["job-1", "job-2"]);
  });

  it("filters by multiple experience levels", async () => {
    const now = new Date().toISOString();
    insertJob(mock, { id: "job-1", company: "JuniorCo", experienceLevel: "junior_mid", firstSeenAt: now });
    insertJob(mock, { id: "job-2", company: "MidCo", experienceLevel: "mid", firstSeenAt: now });
    insertJob(mock, { id: "job-3", company: "SeniorCo", experienceLevel: "senior", firstSeenAt: now });

    const db = getDb(env.DB);
    const input = parseJobsQuery(new URLSearchParams("exps=junior_mid,mid"));
    const result = await queryJobs(db, input);

    expect(result.jobs.map((j: { id: string }) => j.id).sort()).toEqual(["job-1", "job-2"]);
  });

  it("groups beginner into internship and fresher while entry stays 0-1 yrs", async () => {
    const now = new Date().toISOString();
    insertJob(mock, { id: "job-intern", company: "InternCo", experienceLevel: "internship", firstSeenAt: now });
    insertJob(mock, { id: "job-fresher", company: "FresherCo", experienceLevel: "fresher", firstSeenAt: now });
    insertJob(mock, { id: "job-entry", company: "EntryCo", experienceLevel: "entry", firstSeenAt: now });
    insertJob(mock, { id: "job-mid", company: "MidCo", experienceLevel: "mid", firstSeenAt: now });

    const db = getDb(env.DB);
    const ids = (result: Awaited<ReturnType<typeof queryJobs>>) =>
      result.jobs.map((j: { id: string }) => j.id).sort();

    const beginner = await queryJobs(
      db,
      parseJobsQuery(new URLSearchParams("exp=beginner")),
    );
    expect(ids(beginner)).toEqual(["job-fresher", "job-intern"]);

    const entry = await queryJobs(
      db,
      parseJobsQuery(new URLSearchParams("exp=entry")),
    );
    expect(ids(entry)).toEqual(["job-entry"]);

    const fresher = await queryJobs(
      db,
      parseJobsQuery(new URLSearchParams("exp=fresher")),
    );
    expect(ids(fresher)).toEqual(["job-fresher"]);

    const multi = await queryJobs(
      db,
      parseJobsQuery(new URLSearchParams("exps=beginner,entry")),
    );
    expect(ids(multi)).toEqual(["job-entry", "job-fresher", "job-intern"]);
  });

  it("filters by multiple sources", async () => {
    const now = new Date().toISOString();
    insertJob(mock, { id: "job-1", company: "GHCo", source: "greenhouse", firstSeenAt: now });
    insertJob(mock, { id: "job-2", company: "LeverCo", source: "lever", firstSeenAt: now });
    insertJob(mock, { id: "job-3", company: "AshbyCo", source: "ashby", firstSeenAt: now });

    const db = getDb(env.DB);
    const input = parseJobsQuery(new URLSearchParams("sources=greenhouse,lever"));
    const result = await queryJobs(db, input);

    expect(result.jobs.map((j: { id: string }) => j.id).sort()).toEqual(["job-1", "job-2"]);
  });

  it("tagMode=all requires all tags", async () => {
    const now = new Date().toISOString();
    insertJob(mock, { id: "job-1", company: "BothCo", tags: ["typescript", "react"], firstSeenAt: now });
    insertJob(mock, { id: "job-2", company: "TSOnly", tags: ["typescript"], firstSeenAt: now });
    insertJob(mock, { id: "job-3", company: "ReactOnly", tags: ["react"], firstSeenAt: now });

    const db = getDb(env.DB);
    const input = parseJobsQuery(new URLSearchParams("tags=typescript,react&tag_mode=all"));
    const result = await queryJobs(db, input);

    expect(result.jobs.map((j: { id: string }) => j.id)).toEqual(["job-1"]);
  });

  it("tagMode=any matches any tag", async () => {
    const now = new Date().toISOString();
    insertJob(mock, { id: "job-1", company: "BothCo", tags: ["typescript", "react"], firstSeenAt: now });
    insertJob(mock, { id: "job-2", company: "TSOnly", tags: ["typescript"], firstSeenAt: now });
    insertJob(mock, { id: "job-3", company: "ReactOnly", tags: ["react"], firstSeenAt: now });

    const db = getDb(env.DB);
    const input = parseJobsQuery(new URLSearchParams("tags=typescript,react&tag_mode=any"));
    const result = await queryJobs(db, input);

    expect(result.jobs.map((j: { id: string }) => j.id).sort()).toEqual(["job-1", "job-2", "job-3"]);
  });

  it("excludeTags excludes jobs with those tags but not description text", async () => {
    const now = new Date().toISOString();
    insertJob(mock, {
      id: "job-1",
      company: "GoCo",
      tags: ["go", "backend"],
      descriptionSnippet: "We use Go extensively",
      firstSeenAt: now,
    });
    insertJob(mock, {
      id: "job-2",
      company: "NodeCo",
      tags: ["nodejs", "backend"],
      descriptionSnippet: "We use Node.js",
      firstSeenAt: now,
    });
    insertJob(mock, {
      id: "job-3",
      company: "ReactCo",
      tags: ["react", "frontend"],
      descriptionSnippet: "Go is not used here",
      firstSeenAt: now,
    });

    const db = getDb(env.DB);
    const input = parseJobsQuery(new URLSearchParams("exclude_tags=go"));
    const result = await queryJobs(db, input);

    expect(result.jobs.map((j: { id: string }) => j.id).sort()).toEqual(["job-2", "job-3"]);
  });

  it("minSalary filters by USD-normalized salary", async () => {
    const now = new Date().toISOString();
    insertJob(mock, {
      id: "job-1",
      company: "HighPay",
      salaryMin: 150000,
      salaryMax: 200000,
      salaryCurrency: "USD",
      firstSeenAt: now,
    });
    insertJob(mock, {
      id: "job-2",
      company: "MedPay",
      salaryMin: 80000,
      salaryMax: 90000,
      salaryCurrency: "USD",
      firstSeenAt: now,
    });
    insertJob(mock, {
      id: "job-3",
      company: "NoPay",
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      firstSeenAt: now,
    });

    const db = getDb(env.DB);
    const input = parseJobsQuery(new URLSearchParams("min_salary=100000"));
    const result = await queryJobs(db, input);

    expect(result.jobs.map((j: { id: string }) => j.id)).toEqual(["job-1"]);
  });

  it("salary_desc sort orders salaried jobs first by salary desc", async () => {
    const now = new Date().toISOString();
    insertJob(mock, {
      id: "job-1",
      company: "LowPay",
      salaryMin: 80000,
      salaryMax: 100000,
      salaryCurrency: "USD",
      postedAt: now,
      firstSeenAt: now,
    });
    insertJob(mock, {
      id: "job-2",
      company: "HighPay",
      salaryMin: 150000,
      salaryMax: 200000,
      salaryCurrency: "USD",
      postedAt: now,
      firstSeenAt: now,
    });
    insertJob(mock, {
      id: "job-3",
      company: "NoPay",
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      postedAt: now,
      firstSeenAt: now,
    });

    const db = getDb(env.DB);
    const input = parseJobsQuery(new URLSearchParams("sort=salary_desc"));
    const result = await queryJobs(db, input);

    expect(result.jobs[0]?.id).toBe("job-2");
    expect(result.jobs[1]?.id).toBe("job-1");
    expect(result.jobs[2]?.id).toBe("job-3");
  });

  it("countJobs returns total count", async () => {
    const now = new Date().toISOString();
    insertJob(mock, { id: "job-1", company: "Co1", firstSeenAt: now });
    insertJob(mock, { id: "job-2", company: "Co2", firstSeenAt: now });
    insertJob(mock, { id: "job-3", company: "Co3", firstSeenAt: now, isActive: false });

    const db = getDb(env.DB);
    const input = parseJobsQuery(new URLSearchParams(""));
    const total = await countJobs(db, input);
    expect(total).toBe(2);
  });

  it("getJobFacets returns aggregated facets", async () => {
    const now = new Date().toISOString();
    insertJob(mock, { id: "job-1", company: "RemoteCo", workMode: "remote", roleCategory: "backend", region: "us", experienceLevel: "senior", tags: ["typescript", "go"], source: "greenhouse", firstSeenAt: now });
    insertJob(mock, { id: "job-2", company: "HybridCo", workMode: "hybrid", roleCategory: "frontend", region: "eu", experienceLevel: "mid", tags: ["react", "typescript"], source: "lever", firstSeenAt: now });
    insertJob(mock, { id: "job-3", company: "OnsiteCo", workMode: "onsite", roleCategory: "backend", region: "us", experienceLevel: "junior_mid", tags: ["python"], source: "greenhouse", firstSeenAt: now });

    const db = getDb(env.DB);
    const facets = await getJobFacets(db);

    expect(facets.workModes.length).toBeGreaterThan(0);
    expect(facets.roleCategories.length).toBeGreaterThan(0);
    expect(facets.regions.length).toBeGreaterThan(0);
    expect(facets.experienceLevels.length).toBeGreaterThan(0);
    expect(facets.sources.length).toBeGreaterThan(0);
    expect(facets.topTags).toContain("typescript");
    expect(facets.topTags).toContain("react");
  });

  it("buildJobsWhereConditions handles all filter combinations", async () => {
    const now = new Date().toISOString();
    insertJob(mock, { id: "job-1", company: "Co1", workMode: "remote", roleCategory: "backend", region: "us", experienceLevel: "senior", tags: ["typescript"], source: "greenhouse", salaryMin: 150000, salaryMax: 200000, salaryCurrency: "USD", firstSeenAt: now });

    const input = parseJobsQuery(new URLSearchParams("modes=remote&roles=backend&regions=us&exps=senior&sources=greenhouse&tags=typescript&exclude_tags=go&tag_mode=all&min_salary=100000&sort=salary_desc&days=7"));
    const { conditions, isCompletelyUnfiltered } = buildJobsWhereConditions(input, {});

    expect(isCompletelyUnfiltered).toBe(false);
    expect(conditions.length).toBeGreaterThan(0);
  });

  describe("radar D1 query filtering", () => {
    const now = new Date().toISOString();

    function seedRadarJobs(mock: D1Mock): void {
      insertJob(mock, {
        id: "job-good-ts-rust",
        company: "RustCo",
        title: "Backend Engineer",
        workMode: "remote",
        region: "india",
        roleCategory: "backend",
        experienceLevel: "mid",
        tags: ["typescript", "rust"],
        firstSeenAt: now,
      });
      insertJob(mock, {
        id: "job-senior-rust",
        company: "SeniorCo",
        title: "Senior Rust Engineer",
        workMode: "remote",
        region: "india",
        roleCategory: "backend",
        experienceLevel: "senior",
        tags: ["rust"],
        firstSeenAt: now,
      });
      insertJob(mock, {
        id: "job-intern-ts",
        company: "InternCo",
        title: "Software Engineering Intern",
        workMode: "remote",
        region: "india",
        roleCategory: "backend",
        experienceLevel: "internship",
        tags: ["typescript"],
        firstSeenAt: now,
      });
      insertJob(mock, {
        id: "job-us-only",
        company: "USCo",
        title: "Backend Engineer",
        workMode: "remote",
        region: "us",
        roleCategory: "backend",
        experienceLevel: "mid",
        tags: ["typescript", "rust"],
        firstSeenAt: now,
        intelligenceJson: JSON.stringify({ geoScope: "remote_us_only" }),
      });
      insertJob(mock, {
        id: "job-colombia",
        company: "TwilioCo",
        title: "Backend Engineer",
        workMode: "remote",
        region: "global",
        roleCategory: "backend",
        experienceLevel: "mid",
        tags: ["typescript", "rust"],
        firstSeenAt: now,
        intelligenceJson: JSON.stringify({ geoScope: "remote_latam_only" }),
      });
    }

    it("Remote TypeScript & Rust excludes Senior, Internship, and US-only/Colombia jobs", async () => {
      seedRadarJobs(mock);
      const db = getDb(env.DB);
      const input: JobsQueryInput = {
        modes: ["remote"],
        roles: [
          "backend",
          "frontend",
          "fullstack",
          "swe",
          "mobile",
          "devops",
        ],
        regions: ["global", "india"],
        exps: ["fresher", "entry", "junior_mid", "mid", "unspecified"],
        tags: ["typescript", "rust"],
        tagMode: "any",
        days: 14,
        salaryOnly: false,
        sort: "best_match",
        page: 1,
        pageSize: 20,
      };
      const result = await queryJobs(db, input);
      const ids = result.jobs.map((j) => j.id);
      expect(ids).toContain("job-good-ts-rust");
      expect(ids).not.toContain("job-senior-rust");
      expect(ids).not.toContain("job-intern-ts");
      expect(ids).not.toContain("job-us-only");
      expect(ids).not.toContain("job-colombia");
    });

    it("India Backend excludes Deployment Strategist, Technical Support, Veeva Consultant, Client Support", async () => {
      insertJob(mock, {
        id: "job-good-backend",
        company: "GoodCo",
        title: "Backend Engineer",
        workMode: "remote",
        region: "india",
        roleCategory: "backend",
        experienceLevel: "mid",
        tags: ["python", "go"],
        firstSeenAt: now,
      });
      insertJob(mock, {
        id: "job-strategist",
        company: "StratCo",
        title: "Deployment Strategist Lead",
        workMode: "remote",
        region: "india",
        roleCategory: "backend",
        experienceLevel: "mid",
        tags: ["python"],
        firstSeenAt: now,
      });
      insertJob(mock, {
        id: "job-support-analyst",
        company: "SupportCo",
        title: "Technical Support Analyst",
        workMode: "remote",
        region: "india",
        roleCategory: "backend",
        experienceLevel: "mid",
        tags: ["python"],
        firstSeenAt: now,
      });
      insertJob(mock, {
        id: "job-veeva",
        company: "VeevaCo",
        title: "Consultant Veeva Safety",
        workMode: "remote",
        region: "india",
        roleCategory: "backend",
        experienceLevel: "mid",
        tags: ["python"],
        firstSeenAt: now,
      });
      insertJob(mock, {
        id: "job-client-support",
        company: "ClientCo",
        title: "Client Support Analyst",
        workMode: "remote",
        region: "india",
        roleCategory: "backend",
        experienceLevel: "mid",
        tags: ["python"],
        firstSeenAt: now,
      });

      const db = getDb(env.DB);
      const input: JobsQueryInput = {
        role: "backend",
        region: "india",
        tags: ["python"],
        tagMode: "any",
        salaryOnly: false,
        sort: "best_match",
        page: 1,
        pageSize: 20,
      };
      const result = await queryJobs(db, input);
      const ids = result.jobs.map((j) => j.id);
      expect(ids).toContain("job-good-backend");
      expect(ids).not.toContain("job-strategist");
      expect(ids).not.toContain("job-support-analyst");
      expect(ids).not.toContain("job-veeva");
      expect(ids).not.toContain("job-client-support");
    });

    it("India Internships returns Software Engineering Intern (role other) and excludes non-engineering and US-only interns", async () => {
      insertJob(mock, {
        id: "job-swe-intern-other",
        company: "SweCo",
        title: "Software Engineering Intern",
        workMode: "remote",
        region: "global",
        roleCategory: "other",
        experienceLevel: "internship",
        tags: ["python", "java"],
        firstSeenAt: now,
      });
      insertJob(mock, {
        id: "job-health-policy-intern",
        company: "HealthCo",
        title: "Health Policy Intern",
        workMode: "remote",
        region: "india",
        roleCategory: "other",
        experienceLevel: "internship",
        tags: ["research"],
        firstSeenAt: now,
      });
      insertJob(mock, {
        id: "job-finops-intern",
        company: "FinOpsCo",
        title: "FinOps Consulting Intern",
        workMode: "remote",
        region: "india",
        roleCategory: "other",
        experienceLevel: "internship",
        tags: ["finance"],
        firstSeenAt: now,
      });
      insertJob(mock, {
        id: "job-social-media-intern",
        company: "SocialCo",
        title: "Social Media Intern",
        workMode: "remote",
        region: "india",
        roleCategory: "other",
        experienceLevel: "internship",
        tags: ["marketing"],
        firstSeenAt: now,
      });
      insertJob(mock, {
        id: "job-us-intern",
        company: "USInternCo",
        title: "Software Engineering Intern",
        workMode: "remote",
        region: "us",
        roleCategory: "backend",
        experienceLevel: "internship",
        tags: ["typescript"],
        firstSeenAt: now,
        intelligenceJson: JSON.stringify({ geoScope: "remote_us_only" }),
      });

      const db = getDb(env.DB);
      const input: JobsQueryInput = {
        roles: [
          "swe",
          "backend",
          "frontend",
          "fullstack",
          "mobile",
          "ai_ml",
          "data",
          "devops",
          "security",
          "other",
        ],
        regions: ["india", "global"],
        exps: ["internship", "fresher"],
        tags: [],
        days: 14,
        queries: [
          "software engineer intern",
          "software engineering intern",
          "swe intern",
          "sde intern",
          "backend intern",
          "frontend intern",
          "full stack intern",
          "fullstack intern",
          "developer intern",
          "engineering intern",
          "ai intern",
          "ml intern",
          "data intern",
          "devops intern",
          "graduate engineer trainee",
          "software intern",
        ],
        salaryOnly: false,
        sort: "best_match",
        page: 1,
        pageSize: 20,
      };
      const result = await queryJobs(db, input);
      const ids = result.jobs.map((j) => j.id);
      expect(ids).toContain("job-swe-intern-other");
      expect(ids).not.toContain("job-health-policy-intern");
      expect(ids).not.toContain("job-finops-intern");
      expect(ids).not.toContain("job-social-media-intern");
      expect(ids).not.toContain("job-us-intern");
    });
  });
});

describe("validation geo & exclude terms parsing", () => {
  it("parses eligible_country, geo_mode and exclude_terms", () => {
    const params = new URLSearchParams(
      "eligible_country=IN&geo_mode=confirmed&exclude_terms=annotator,evaluator",
    );
    const parsed = parseJobsQuery(params);
    expect(parsed.eligibleCountry).toBe("IN");
    expect(parsed.geoMode).toBe("confirmed");
    expect(parsed.excludeTerms).toEqual(["annotator", "evaluator"]);

    const params2 = new URLSearchParams("country=US&geo_mode=include_uncertain&excludeTerms=translation");
    const parsed2 = parseJobsQuery(params2);
    expect(parsed2.eligibleCountry).toBe("US");
    expect(parsed2.geoMode).toBe("include_uncertain");
    expect(parsed2.excludeTerms).toEqual(["translation"]);
  });

  it("normalizes tag aliases in parseTags and parseExcludeTags", () => {
    const parsed = parseJobsQuery(
      new URLSearchParams("tags=node.js,next.js,express.js,postgres&exclude_tags=k8s,c%2B%2B"),
    );
    expect(parsed.tags).toEqual(["nodejs", "nextjs", "express", "postgresql"]);
    expect(parsed.excludeTags).toEqual(["kubernetes", "cpp"]);
  });
});

describe("evaluateJobGeoEligibility", () => {
  const job = (overrides: Partial<import("../lib/geo").JobLike> = {}) => ({
    region: "global",
    location: "Remote",
    title: "Backend Engineer",
    descriptionSnippet: "",
    descriptionHtml: "",
    intelligenceJson: "{}",
    workMode: "remote",
    ...overrides,
  } as import("../lib/geo").JobLike);

  it("returns uncertain for bare remote/global with no confirmation (India)", () => {
    const result = evaluateJobGeoEligibility(job({ region: "global" }), {
      country: "IN",
    });
    expect(result.geoCategory).toBe("uncertain");
    expect(result.eligibilityStatus).toBe("uncertain");
  });

  it("treats region=india as India-eligible", () => {
    const result = evaluateJobGeoEligibility(
      job({ region: "india" }),
      { country: "IN" },
    );
    expect(result.geoCategory).toBe("india_remote");
    expect(result.eligibilityStatus).toBe("eligible");
  });

  it("treats remote_worldwide as worldwide eligible", () => {
    const result = evaluateJobGeoEligibility(
      job({ region: "global", intelligenceJson: JSON.stringify({ geoScope: "remote_worldwide" }) }),
      { country: "IN" },
    );
    expect(result.geoCategory).toBe("worldwide_remote");
    expect(result.eligibilityStatus).toBe("eligible");
  });

  it("treats country-restricted Mexico tagged global as ineligible for India/Worldwide", () => {
    const mx = job({
      region: "global",
      intelligenceJson: JSON.stringify({ geoScope: "remote_latam_only", eligibleCountries: ["MX"] }),
      title: "Backend Engineer (Mexico)",
    });
    const inResult = evaluateJobGeoEligibility(mx, { country: "IN" });
    expect(inResult.geoCategory).toBe("country_restricted");
    expect(inResult.eligibilityStatus).toBe("ineligible");

    const usResult = evaluateJobGeoEligibility(mx, { country: "US" });
    expect(usResult.eligibilityStatus).toBe("ineligible");
  });

  it("detects US-only via text and excludes from India", () => {
    const result = evaluateJobGeoEligibility(
      job({
        region: "global",
        location: "Remote - US only",
        intelligenceJson: "{}",
      }),
      { country: "IN" },
    );
    expect(result.eligibilityStatus).toBe("ineligible");
    expect(result.excludedCountries).toContain("US");
  });

  it("detects Turkey, Chile, Argentina, Australia, Canada via text", () => {
    for (const [country, text] of [
      ["TR", "Remote | Turkey"],
      ["CL", "Remote (Chile)"],
      ["AR", "Argentina only"],
      ["AU", "AUS only"],
      ["CA", "Remote - Canada"],
    ]) {
      const result = evaluateJobGeoEligibility(
        job({ region: "global", location: text }),
        { country: "IN" },
      );
      expect(result.eligibilityStatus).toBe("ineligible");
      expect(result.excludedCountries).toContain(country);
    }
  });

  it("detects EU/UK and LATAM/APAC region restrictions", () => {
    const eu = evaluateJobGeoEligibility(job({ location: "EU only" }), {
      country: "IN",
    });
    expect(eu.eligibilityStatus).toBe("ineligible");

    const latam = evaluateJobGeoEligibility(
      job({ location: "Remote - Latam only" }),
      { country: "IN" },
    );
    expect(latam.eligibilityStatus).toBe("ineligible");

    const apac = evaluateJobGeoEligibility(
      job({ location: "Remote (APAC)" }),
      { country: "SG" },
    );
    expect(apac.eligibilityStatus).toBe("eligible");
  });

  it("geoMode=confirmed excludes uncertain jobs", () => {
    const result = evaluateJobGeoEligibility(
      job({ region: "global" }),
      { country: "IN", geoMode: "confirmed" },
    );
    expect(result.eligibilityStatus).toBe("ineligible");
  });

  it("parses eligibleCountries and geoConfidence from intelligence_json", () => {
    const result = evaluateJobGeoEligibility(
      job({
        region: "global",
        intelligenceJson: JSON.stringify({
          geoScope: "remote_india",
          eligibleCountries: ["IN"],
          excludedCountries: ["US"],
          geoConfidence: 95,
          geoReason: "India hiring",
        }),
      }),
      { country: "IN" },
    );
    expect(result.eligibleCountries).toContain("IN");
    expect(result.excludedCountries).toContain("US");
    expect(result.geoConfidence).toBe(95);
    expect(result.geoReason).toBe("India hiring");
    expect(result.eligibilityStatus).toBe("eligible");
  });
});

describe("jobMatchesQueryFilter", () => {
  it("excludes excludeTerms matches in title/snippet", () => {
    const job = {
      id: "j1",
      contentHash: "h",
      source: "greenhouse",
      externalId: "",
      company: "Co",
      companySlug: "co",
      title: "Data Annotator",
      location: "Remote",
      workMode: "remote",
      region: "global",
      roleCategory: "ai_ml",
      experienceLevel: "mid",
      tagsJson: "[]",
      tagsText: "",
      applyUrl: "https://example.com/apply/j1",
      sourceUrl: "",
      descriptionSnippet: "",
      descriptionHtml: "",
      postedAt: new Date().toISOString(),
      firstSeenAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
      isActive: true,
      intelligenceJson: "{}",
    } as unknown as import("../db/queries").JobRow;

    const input: JobsQueryInput = {
      q: undefined,
      modes: undefined,
      role: undefined,
      roles: ["ai_ml"],
      region: undefined,
      regions: undefined,
      exp: undefined,
      exps: undefined,
      source: undefined,
      sources: undefined,
      tags: [],
      excludeTags: undefined,
      tagMode: "any",
      days: undefined,
      salaryOnly: false,
      minSalary: undefined,
      sort: "remote_first",
      page: 1,
      pageSize: 20,
      queries: undefined,
      locations: undefined,
      nl: undefined,
      scored: undefined,
      excludeTerms: ["annotator"],
    };
    expect(jobMatchesQueryFilter(job, input)).toBe(false);

    const input2 = { ...input, excludeTerms: ["translator"] };
    expect(jobMatchesQueryFilter(job, input2)).toBe(true);
  });

  it("applies eligibleCountry India eligibility (confirmed excludes uncertain global)", () => {
    const indiaJob = {
      id: "j1",
      contentHash: "h",
      source: "greenhouse",
      externalId: "",
      company: "Co",
      companySlug: "co",
      title: "Backend Engineer",
      location: "Remote",
      workMode: "remote",
      region: "india",
      roleCategory: "backend",
      experienceLevel: "mid",
      tagsJson: "[]",
      tagsText: "",
      applyUrl: "https://example.com/apply/j1",
      sourceUrl: "",
      descriptionSnippet: "",
      descriptionHtml: "",
      postedAt: new Date().toISOString(),
      firstSeenAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
      isActive: true,
      intelligenceJson: "{}",
    } as unknown as import("../db/queries").JobRow;

    const globalJob = {
      ...indiaJob,
      id: "j2",
      region: "global",
      company: "GlobalCo",
      companySlug: "globalco",
    };

    const input: JobsQueryInput = {
      modes: undefined,
      role: undefined,
      roles: ["backend"],
      regions: undefined,
      region: undefined,
      exp: undefined,
      exps: undefined,
      tags: [],
      tagMode: "any",
      eligibleCountry: "IN",
      geoMode: "confirmed",
      salaryOnly: false,
      sort: "remote_first",
      page: 1,
      pageSize: 20,
      q: undefined,
      queries: undefined,
      locations: undefined,
      source: undefined,
      sources: undefined,
      excludeTags: undefined,
      excludeTerms: undefined,
      days: undefined,
      minSalary: undefined,
      nl: undefined,
      scored: undefined,
    };
    expect(jobMatchesQueryFilter(indiaJob, input)).toBe(true);
    expect(jobMatchesQueryFilter(globalJob, input)).toBe(false);
  });
});

describe("search vs radar consistency", () => {
  let mock: D1Mock;
  let env: Env;

  beforeEach(() => {
    mock = createD1Mock();
    env = { DB: mock.d1 } as unknown as Env;
  });

  afterEach(() => {
    mock.close();
  });

  function insertRadarJob(mock: D1Mock, seed: {
    id: string;
    company: string;
    title?: string;
    workMode?: string;
    region?: string;
    roleCategory?: string;
    experienceLevel?: string;
    tags?: string[];
    intelligenceJson?: string;
    postedAt?: string;
    firstSeenAt: string;
  }): void {
    const tags = seed.tags ?? [];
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
        null,
        null,
        null,
        `https://example.com/apply/${seed.id}`,
        "",
        "",
        "",
        seed.postedAt ?? seed.firstSeenAt,
        seed.firstSeenAt,
        seed.firstSeenAt,
        1,
        seed.intelligenceJson ?? "{}",
      );
  }

  const now = new Date().toISOString();

  function seedConsistencyJobs(mock: D1Mock): void {
    insertRadarJob(mock, {
      id: "good-india-backend",
      company: "IndiaCo",
      title: "Backend Engineer",
      workMode: "remote",
      region: "india",
      roleCategory: "backend",
      experienceLevel: "entry",
      tags: ["typescript", "rust"],
      firstSeenAt: now,
    });
    insertRadarJob(mock, {
      id: "good-worldwide",
      company: "WorldCo",
      title: "Rust Engineer",
      workMode: "remote",
      region: "global",
      roleCategory: "backend",
      experienceLevel: "entry",
      tags: ["typescript", "rust"],
      intelligenceJson: JSON.stringify({ geoScope: "remote_worldwide" }),
      firstSeenAt: now,
    });
    insertRadarJob(mock, {
      id: "mx-global-restricted",
      company: "MxCo",
      title: "Backend Engineer",
      workMode: "remote",
      region: "global",
      roleCategory: "backend",
      experienceLevel: "entry",
      tags: ["typescript", "rust"],
      intelligenceJson: JSON.stringify({ geoScope: "remote_latam_only", eligibleCountries: ["MX"] }),
      firstSeenAt: now,
    });
    insertRadarJob(mock, {
      id: "us-only-global",
      company: "USCo",
      title: "Backend Engineer",
      workMode: "remote",
      region: "global",
      roleCategory: "backend",
      experienceLevel: "entry",
      tags: ["typescript", "rust"],
      intelligenceJson: JSON.stringify({ geoScope: "remote_us_only" }),
      firstSeenAt: now,
    });
    insertRadarJob(mock, {
      id: "uncertain-global",
      company: "UncertainCo",
      title: "Backend Engineer",
      workMode: "remote",
      region: "global",
      roleCategory: "backend",
      experienceLevel: "entry",
      tags: ["typescript", "rust"],
      firstSeenAt: now,
    });
    insertRadarJob(mock, {
      id: "senior-rust",
      company: "SeniorCo",
      title: "Senior Rust Engineer",
      workMode: "remote",
      region: "india",
      roleCategory: "backend",
      experienceLevel: "senior",
      tags: ["rust"],
      firstSeenAt: now,
    });
    insertRadarJob(mock, {
      id: "ai-annotator",
      company: "AiCo",
      title: "Data Annotator",
      workMode: "remote",
      region: "global",
      roleCategory: "ai_ml",
      experienceLevel: "fresher",
      tags: ["python"],
      firstSeenAt: now,
    });
  }

  async function runStarter(radar: (typeof STARTER_RADARS)[number]) {
    const db = getDb(env.DB);
    const params = radarFiltersToSearchParams(radar.filters);
    const input = parseJobsQuery(params);
    const result = await queryJobs(db, input);
    const dbIds = new Set(result.jobs.map((j) => j.id));
    const filterIds = new Set(
      result.jobs.filter((j) => jobMatchesQueryFilter(j, input, Date.now())).map((j) => j.id),
    );
    return { dbIds, filterIds, input, result };
  }

  it("queryJobs and jobMatchesQueryFilter agree on all starter radars", async () => {
    seedConsistencyJobs(mock);
    for (const radar of STARTER_RADARS) {
      const { dbIds, filterIds } = await runStarter(radar);
      // Every job returned by queryJobs must pass the shared JS filter.
      for (const id of dbIds) {
        expect(filterIds.has(id)).toBe(true);
      }
      // Starter-specific geo assertions.
      if (radar.id === "starter-remote-ts-rust") {
        expect(dbIds).toContain("good-india-backend");
        expect(dbIds).toContain("good-worldwide");
        expect(dbIds).not.toContain("mx-global-restricted");
        expect(dbIds).not.toContain("us-only-global");
        expect(dbIds).not.toContain("uncertain-global");
        expect(dbIds).not.toContain("senior-rust");
      }
      if (radar.id === "starter-india-backend") {
        expect(dbIds).toContain("good-india-backend");
        expect(dbIds).toContain("good-worldwide");
        expect(dbIds).not.toContain("mx-global-restricted");
        expect(dbIds).not.toContain("us-only-global");
        expect(dbIds).not.toContain("uncertain-global");
      }
      if (radar.id === "starter-india-internships") {
        expect(dbIds).not.toContain("senior-rust");
      }
      if (radar.id === "starter-fresh-ai-ml") {
        expect(dbIds).not.toContain("ai-annotator");
        expect(dbIds).not.toContain("senior-rust");
      }
    }
  });

  it("geo/stack searches are consistent between queryJobs and jobMatchesQueryFilter", async () => {
    seedConsistencyJobs(mock);
    const db = getDb(env.DB);

    const stackInput: JobsQueryInput = {
      tags: ["typescript"],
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
    const result = await queryJobs(db, stackInput);
    const ids = new Set(result.jobs.map((j) => j.id));
    expect(ids).toContain("good-india-backend");
    expect(ids).toContain("good-worldwide");
    expect(ids).not.toContain("mx-global-restricted");
    expect(ids).not.toContain("uncertain-global");
    for (const id of ids) {
      expect(jobMatchesQueryFilter(result.jobs.find((j) => j.id === id)!, stackInput, Date.now())).toBe(true);
    }

    const excludeInput: JobsQueryInput = {
      ...stackInput,
      excludeTerms: ["engineer"],
      roles: undefined,
      role: undefined,
    };
    const excludeResult = await queryJobs(db, excludeInput);
    const excludeIds = new Set(excludeResult.jobs.map((j) => j.id));
    expect(excludeIds).not.toContain("good-india-backend");
    expect(excludeIds).not.toContain("good-worldwide");
  });
});