import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { JobRow } from "../db/schema";
import { getDb, queryJobs } from "../db/queries";
import {
  loadUserInterests,
  saveUserInterests,
} from "../lib/interests";
import { parseJobsQuery } from "../lib/validation";
import { upsertGoogleUserAndCreateSession } from "../lib/session";
import { loader } from "../routes/home";
import { createD1Mock, type D1Mock } from "./d1Mock";

const ORIGIN = "https://jobot.example";
const PROFILE = {
  sub: "google-sub-home",
  email: "ada@example.com",
  emailVerified: true,
  name: "Ada Lovelace",
  avatarUrl: "https://example.com/ada.png",
};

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

function makeContext(mock: D1Mock, overrides: Partial<Env> = {}) {
  const waiting: Promise<unknown>[] = [];
  const env = { DB: mock.d1, ...overrides } as unknown as Env;
  const context = {
    cloudflare: {
      env,
      ctx: {
        waitUntil: (promise: Promise<unknown>) => {
          waiting.push(promise);
        },
        passThroughOnException: () => {},
      },
    },
  };
  return { env, context, waiting };
}

function loaderArgs(request: Request, context: unknown) {
  return { request, params: {}, context } as unknown as Parameters<
    typeof loader
  >[0];
}

describe("parseJobsQuery interests flag", () => {
  it("parses the interests flag", () => {
    expect(
      parseJobsQuery(new URLSearchParams("interests=1")).interests,
    ).toBe(true);
    expect(
      parseJobsQuery(new URLSearchParams("interests=0")).interests,
    ).toBe(false);
    expect(
      parseJobsQuery(new URLSearchParams("interests=true")).interests,
    ).toBe(true);
    expect(
      parseJobsQuery(new URLSearchParams("interests=false")).interests,
    ).toBe(false);
    expect(parseJobsQuery(new URLSearchParams("")).interests).toBe(false);
  });
});

describe("queryJobs with interests option", () => {
  let mock: D1Mock;

  beforeEach(() => {
    mock = createD1Mock();
  });

  afterEach(() => {
    mock.close();
  });

  it("filters jobs by configured interests", async () => {
    const env = { DB: mock.d1 } as unknown as Env;
    insertUser(mock, "user-1");
    await saveUserInterests(env, "user-1", { roles: ["backend"] });
    insertJob(mock, {
      id: "job-backend",
      company: "Acme",
      roleCategory: "backend",
      firstSeenAt: new Date().toISOString(),
    });
    insertJob(mock, {
      id: "job-frontend",
      company: "Globex",
      roleCategory: "frontend",
      firstSeenAt: new Date().toISOString(),
    });

    const db = getDb(env.DB);
    const input = parseJobsQuery(new URLSearchParams(""));
    const interests = await loadUserInterests(env, "user-1");
    const result = await queryJobs(db, input, { interests });

    expect(result.jobs.map((job) => job.id)).toEqual(["job-backend"]);
  });

  it("lets explicit input filters take precedence over interests", async () => {
    const env = { DB: mock.d1 } as unknown as Env;
    insertUser(mock, "user-1");
    await saveUserInterests(env, "user-1", { roles: ["backend"] });
    insertJob(mock, {
      id: "job-backend",
      company: "Acme",
      roleCategory: "backend",
      firstSeenAt: new Date().toISOString(),
    });
    insertJob(mock, {
      id: "job-frontend",
      company: "Globex",
      roleCategory: "frontend",
      firstSeenAt: new Date().toISOString(),
    });

    const db = getDb(env.DB);
    const input = parseJobsQuery(new URLSearchParams("role=frontend"));
    const interests = await loadUserInterests(env, "user-1");
    const result = await queryJobs(db, input, { interests });

    expect(result.jobs.map((job) => job.id)).toEqual(["job-frontend"]);
  });

  it("applies salaryOnly from interests", async () => {
    const env = { DB: mock.d1 } as unknown as Env;
    insertUser(mock, "user-1");
    await saveUserInterests(env, "user-1", { salaryOnly: true });
    insertJob(mock, {
      id: "job-with-salary",
      company: "Acme",
      roleCategory: "backend",
      salaryMin: 100_000,
      firstSeenAt: new Date().toISOString(),
    });
    insertJob(mock, {
      id: "job-no-salary",
      company: "Globex",
      roleCategory: "backend",
      salaryMin: null,
      salaryMax: null,
      firstSeenAt: new Date().toISOString(),
    });

    const db = getDb(env.DB);
    const input = parseJobsQuery(new URLSearchParams(""));
    const interests = await loadUserInterests(env, "user-1");
    const result = await queryJobs(db, input, { interests });
    expect(result.jobs.map((job) => job.id)).toEqual(["job-with-salary"]);
  });

  it("applies salaryOnly from the input even when interests do not set it", async () => {
    const env = { DB: mock.d1 } as unknown as Env;
    insertUser(mock, "user-1");
    await saveUserInterests(env, "user-1", { roles: ["backend"] });
    insertJob(mock, {
      id: "job-with-salary",
      company: "Acme",
      roleCategory: "backend",
      salaryMin: 100_000,
      firstSeenAt: new Date().toISOString(),
    });
    insertJob(mock, {
      id: "job-no-salary",
      company: "Globex",
      roleCategory: "backend",
      salaryMin: null,
      salaryMax: null,
      firstSeenAt: new Date().toISOString(),
    });

    const db = getDb(env.DB);
    const input = parseJobsQuery(new URLSearchParams("salary=1"));
    const interests = await loadUserInterests(env, "user-1");
    const result = await queryJobs(db, input, { interests });
    expect(result.jobs.map((job) => job.id)).toEqual(["job-with-salary"]);
  });

  it("combines the search FTS query with interest skills FTS query", async () => {
    const env = { DB: mock.d1 } as unknown as Env;
    insertUser(mock, "user-1");
    await saveUserInterests(env, "user-1", { skills: ["rust"] });
    insertJob(mock, {
      id: "job-both",
      company: "Both Co",
      roleCategory: "backend",
      tags: ["kubernetes", "rust"],
      firstSeenAt: new Date().toISOString(),
    });
    insertJob(mock, {
      id: "job-rust",
      company: "Rust Co",
      roleCategory: "backend",
      tags: ["rust"],
      firstSeenAt: new Date().toISOString(),
    });
    insertJob(mock, {
      id: "job-kubernetes",
      company: "K8s Co",
      roleCategory: "backend",
      tags: ["kubernetes"],
      firstSeenAt: new Date().toISOString(),
    });

    const db = getDb(env.DB);
    const input = parseJobsQuery(new URLSearchParams("tags=kubernetes"));
    const interests = await loadUserInterests(env, "user-1");
    const result = await queryJobs(db, input, { interests });

    expect(result.jobs.map((job) => job.id)).toEqual(["job-both"]);
  });

  it("still applies days freshness filter when interests are active", async () => {
    const env = { DB: mock.d1 } as unknown as Env;
    insertUser(mock, "user-1");
    await saveUserInterests(env, "user-1", { roles: ["backend"] });
    const now = Date.now();
    insertJob(mock, {
      id: "job-recent",
      company: "Recent Co",
      roleCategory: "backend",
      firstSeenAt: new Date(now - 2 * 60 * 60 * 1000).toISOString(),
    });
    insertJob(mock, {
      id: "job-stale",
      company: "Stale Co",
      roleCategory: "backend",
      firstSeenAt: new Date(now - 10 * 24 * 60 * 60 * 1000).toISOString(),
    });

    const db = getDb(env.DB);
    const input = parseJobsQuery(new URLSearchParams("days=3"));
    const interests = await loadUserInterests(env, "user-1");
    const result = await queryJobs(db, input, { interests });

    expect(result.jobs.map((job) => job.id)).toEqual(["job-recent"]);
  });
});

describe("home loader with interests=1", () => {
  let mock: D1Mock;

  beforeEach(() => {
    mock = createD1Mock();
  });

  afterEach(() => {
    mock.close();
  });

  it("loads user interests and filters jobs when interests=1", async () => {
    const { context, env } = makeContext(mock);
    const created = await upsertGoogleUserAndCreateSession(env, PROFILE);

    await saveUserInterests(env, created.user.id, { roles: ["backend"] });
    insertJob(mock, {
      id: "job-backend",
      company: "Acme",
      roleCategory: "backend",
      firstSeenAt: new Date().toISOString(),
    });
    insertJob(mock, {
      id: "job-frontend",
      company: "Globex",
      roleCategory: "frontend",
      firstSeenAt: new Date().toISOString(),
    });

    const request = new Request(`${ORIGIN}/?interests=1`, {
      headers: { cookie: `jobot_session=${created.token}` },
    });
    const data = await loader(loaderArgs(request, context));

    expect(data.hasInterests).toBe(true);
    expect(data.interestSummary).toContain("roles: backend");
    expect(data.filters.interests).toBe(true);
    expect(data.jobs.map((job: JobRow) => job.id)).toEqual(["job-backend"]);
  });
});
