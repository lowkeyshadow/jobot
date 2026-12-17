import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "../db/queries";
import { jobs } from "../db/schema";
import { saveUserInterests } from "../lib/interests";
import { upsertGoogleUserAndCreateSession } from "../lib/session";
import { loader } from "../routes/home";
import { createD1Mock, type D1Mock } from "./d1Mock";

const ORIGIN = "https://jobot.example";
const APP_DIR = fileURLToPath(new URL("..", import.meta.url));

function makeContext(mock: D1Mock) {
  const env = { DB: mock.d1 } as unknown as Env;
  const waiting: Promise<unknown>[] = [];
  return {
    env,
    context: {
      cloudflare: {
        env,
        ctx: {
          waitUntil: (promise: Promise<unknown>) => {
            waiting.push(promise);
          },
          passThroughOnException: () => {},
        },
      },
    },
    waiting,
  };
}

function loaderArgs(request: Request, context: unknown) {
  return { request, params: {}, context } as unknown as Parameters<
    typeof loader
  >[0];
}

async function createUser(env: Env) {
  const email = `intel-${crypto.randomUUID()}@example.com`;
  return upsertGoogleUserAndCreateSession(env, {
    sub: `sub-${email}`,
    email,
    emailVerified: true,
    name: "Intelligence Tester",
    avatarUrl: "",
  });
}

type JobSeed = Partial<typeof jobs.$inferInsert> & {
  id: string;
  tags?: string[];
};

async function insertJob(env: Env, seed: JobSeed) {
  const now = new Date().toISOString();
  const tags = seed.tags ?? [];
  const { tags: _tags, ...overrides } = seed;
  await getDb(env.DB).insert(jobs).values({
    contentHash: `hash-${overrides.id}`,
    source: "greenhouse",
    externalId: "",
    company: "Acme",
    companySlug: "acme",
    title: "Backend Engineer",
    location: "Remote - India",
    workMode: "remote",
    region: "india",
    roleCategory: "backend",
    experienceLevel: "mid",
    tagsJson: JSON.stringify(tags),
    tagsText: tags.join(" "),
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: "USD",
    applyUrl: `https://example.com/apply/${overrides.id}`,
    sourceUrl: "",
    descriptionSnippet: "Build services",
    descriptionHtml: "<p>Build services</p>",
    descriptionKey: "",
    postedAt: now,
    firstSeenAt: now,
    lastSeenAt: now,
    isActive: true,
    canonicalKey: "",
    yearsMin: null,
    yearsMax: null,
    qualityScore: 75,
    intelligenceJson: "{}",
    ...overrides,
  });
}

function walk(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "tests" || entry === "node_modules") {
      continue;
    }
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      files.push(...walk(full));
    } else if (/\.(ts|tsx|js|jsx)$/.test(entry)) {
      files.push(full);
    }
  }
  return files;
}

function sessionRequest(path: string, token: string): Request {
  return new Request(`${ORIGIN}${path}`, {
    headers: { cookie: `jobot_session=${token}` },
  });
}

describe("home loader intelligence integration", () => {
  let mock: D1Mock;

  beforeEach(() => {
    mock = createD1Mock();
  });

  afterEach(() => {
    mock.close();
  });

  it("applies natural language queries when nl=1", async () => {
    const { env, context } = makeContext(mock);
    const created = await createUser(env);
    await insertJob(env, {
      id: "job-nl-match",
      title: "Backend Intern",
      roleCategory: "backend",
      workMode: "remote",
      region: "india",
      experienceLevel: "internship",
      tags: ["react", "typescript"],
    });
    await insertJob(env, {
      id: "job-nl-other",
      title: "Backend Engineer",
      roleCategory: "backend",
      workMode: "remote",
      region: "india",
      experienceLevel: "mid",
      tags: ["react"],
    });

    const request = new Request(
      `${ORIGIN}/?nl=1&q=${encodeURIComponent(
        "remote backend internships in India with React",
      )}`,
      { headers: { cookie: `jobot_session=${created.token}` } },
    );
    const data = await loader(loaderArgs(request, context));

    expect(data.parsedQuery).not.toBeNull();
    expect(data.parsedQuery?.filters.mode).toBe("remote");
    expect(data.parsedQuery?.filters.role).toBe("backend");
    expect(data.parsedQuery?.filters.exp).toBe("internship");
    expect(data.parsedQuery?.filters.region).toBe("india");
    expect(data.parsedQuery?.filters.tags).toContain("react");
    expect(data.filters.nl).toBe(true);
    expect(data.filters.mode).toBe("remote");
    expect(data.filters.exp).toBe("internship");
    expect(data.jobs.map((job) => job.id)).toEqual(["job-nl-match"]);
  });

  it("computes matchScores and sorts by rankingScore for best_match", async () => {
    const { env, context } = makeContext(mock);
    const created = await createUser(env);
    await saveUserInterests(env, created.user.id, {
      roles: ["backend"],
      workModes: ["remote"],
      regions: ["india"],
      experienceLevels: ["internship"],
      skills: ["typescript", "react"],
    });
    const postedAt = "2026-06-01T12:00:00.000Z";
    await insertJob(env, {
      id: "job-low-fit",
      title: "Senior Frontend Engineer",
      roleCategory: "frontend",
      workMode: "onsite",
      region: "us",
      experienceLevel: "senior",
      tags: ["python"],
      postedAt,
      firstSeenAt: postedAt,
      lastSeenAt: postedAt,
      qualityScore: 95,
    });
    await insertJob(env, {
      id: "job-high-fit",
      title: "Backend Intern",
      roleCategory: "backend",
      workMode: "remote",
      region: "india",
      experienceLevel: "internship",
      tags: ["typescript", "react"],
      postedAt,
      firstSeenAt: postedAt,
      lastSeenAt: postedAt,
      qualityScore: 70,
    });

    const request = sessionRequest("/?sort=best_match", created.token);
    const data = await loader(loaderArgs(request, context));

    expect(data.filters.sort).toBe("best_match");
    expect(data.matchScores).not.toBeNull();
    expect(data.matchScores?.["job-high-fit"]).toBeDefined();
    expect(data.matchScores?.["job-low-fit"]).toBeDefined();
    expect(
      data.matchScores!["job-high-fit"].rankingScore,
    ).toBeGreaterThan(data.matchScores!["job-low-fit"].rankingScore);
    expect(data.jobs.map((job) => job.id)).toEqual([
      "job-high-fit",
      "job-low-fit",
    ]);
  });

  it("preserves extended filters and best_match in pagination links", () => {
    const home = readFileSync(join(APP_DIR, "routes", "home.tsx"), "utf8");
    expect(home).toContain("applyNaturalLanguageQuery");
    expect(home).toContain("rankingScore");
    expect(home).toContain('params.set("queries"');
    expect(home).toContain('params.set("locations"');
    expect(home).toContain('params.set("min_match_score"');
    expect(home).toContain('params.set("nl"');
    expect(home).toContain('params.set("sort", "best_match")');
    expect(home).toContain("applicationsByJobId");
    expect(home).toContain("onApplicationChange");
    expect(home).toContain("onFeedbackChange");
  });

  it("meets zero redundancy and semantic token rules", () => {
    const sourceFiles = walk(APP_DIR);
    const banned = /\b(?:gray|zinc|slate|neutral)-\d{2,3}\b/g;
    const violations: string[] = [];
    for (const file of sourceFiles) {
      const matches = readFileSync(file, "utf8").match(banned);
      if (matches) {
        violations.push(
          `${relative(APP_DIR, file)}: ${Array.from(new Set(matches)).join(", ")}`,
        );
      }
    }
    expect(violations).toEqual([]);

    const componentFiles = sourceFiles.filter(
      (file) =>
        file.includes(`${join(APP_DIR, "components")}`) ||
        file.includes(`${join(APP_DIR, "routes")}`),
    );
    const source = componentFiles.map((file) => readFileSync(file, "utf8")).join("\n");
    const count = (label: string) => source.split(label).length - 1;
    expect(count("Reset filters")).toBe(1);
    expect(count("Save Radar")).toBe(1);
    expect(count("Clear hidden")).toBe(1);
  });
});
