import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getDb, queryJobs } from "../db/queries";
import { jobs } from "../db/schema";
import { buildFeedbackProfileAdjustments, deleteJobFeedback, listUserFeedback, loadFeedbackAdjustments, normalizeFeedbackSignal, recordJobFeedback } from "../lib/feedback";
import { jobMatchesRadarFilters } from "../lib/interests";
import {
  buildDefaultCandidateProfile,
  scoreJobForCandidate,
} from "../lib/matching";
import { applyNaturalLanguageQuery } from "../lib/nlQuery";
import {
  deleteApplication,
  getPipelineCounts,
  listApplications,
  upsertApplication,
} from "../lib/pipeline";
import {
  deleteCandidateProfile,
  getDefaultCandidateProfile,
  listCandidateProfiles,
  setDefaultCandidateProfile,
  upsertCandidateProfile,
} from "../lib/profiles";
import {
  STARTER_RADARS,
  cloneFilters,
  normalizeFilters,
  radarFiltersToSearchParams,
  sameFilters,
  searchParamsToRadarFilters,
  emptyRadarFilters,
} from "../lib/radars";
import { saveUserInterests } from "../lib/interests";
import { executeToolCall } from "../lib/mcp/tools";
import { createUserApiKey } from "../lib/mcp/auth";
import { authenticateMcpRequest, type McpAuth } from "../lib/mcp/auth";
import { upsertGoogleUserAndCreateSession } from "../lib/session";
import { parseJobsQuery } from "../lib/validation";
import { createD1Mock, type D1Mock } from "./d1Mock";
import { loader as jobsLoader } from "../routes/api.jobs";
import { action as profilesAction, loader as profilesLoader } from "../routes/api.profiles";
import { action as pipelineAction, loader as pipelineLoader } from "../routes/api.pipeline";
import { action as feedbackAction, loader as feedbackLoader } from "../routes/api.feedback";
import { action as resumeAnalyzeAction } from "../routes/api.resume.analyze";

const ORIGIN = "https://jobot.example";

function makeEnv(mock: D1Mock): Env {
  return { DB: mock.d1 } as unknown as Env;
}

function makeContext(mock: D1Mock, env: Env) {
  const waiting: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => {
      waiting.push(promise);
    },
    passThroughOnException: () => {},
  };
  return {
    cloudflare: { env, ctx },
    waiting,
  };
}

function loaderArgs(request: Request, context: unknown) {
  return { request, params: {}, context } as never;
}
function actionArgs(request: Request, context: unknown) {
  return { request, params: {}, context } as never;
}

async function createUser(env: Env, label = "phase3a") {
  const email = `${label}-${crypto.randomUUID()}@example.com`;
  return upsertGoogleUserAndCreateSession(
    env,
    {
      sub: `sub-${email}`,
      email,
      emailVerified: true,
      name: "Test User",
      avatarUrl: "",
    },
  );
}

async function insertJob(
  env: Env,
  overrides: Partial<typeof jobs.$inferInsert> & { id: string },
) {
  const now = new Date().toISOString();
  const tags = ["typescript"];
  await getDb(env.DB).insert(jobs).values({
    contentHash: `hash-${overrides.id}`,
    source: "greenhouse",
    externalId: "",
    company: "Acme",
    companySlug: "acme",
    title: "Backend Engineer",
    location: "Remote",
    workMode: "remote",
    region: "global",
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
    postedAt: now,
    firstSeenAt: now,
    lastSeenAt: now,
    isActive: true,
    ...overrides,
  });
  return overrides.id;
}

function sessionRequest(
  path: string,
  token: string,
  init: RequestInit = {},
): Request {
  const headers = new Headers(init.headers);
  headers.set("origin", ORIGIN);
  headers.set("cookie", `jobot_session=${token}`);
  if (init.body && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  return new Request(`${ORIGIN}${path}`, { ...init, headers });
}

describe("Phase 3A profiles", () => {
  let mock: D1Mock;
  let env: Env;
  beforeEach(() => {
    mock = createD1Mock();
    env = makeEnv(mock);
  });
  afterEach(() => mock.close());

  it("falls back to interests, persists profiles, updates partially, switches defaults, and deletes", async () => {
    const { user } = await createUser(env);
    await saveUserInterests(env, user.id, {
      roles: ["backend"],
      skills: ["typescript"],
    });
    const fallback = await getDefaultCandidateProfile(env, user.id);
    expect(fallback.id).toBe("default");
    expect(fallback.roles).toEqual(["backend"]);
    expect(fallback.skills.map((skill) => skill.name)).toContain("typescript");
    expect((await listCandidateProfiles(env, user.id))).toHaveLength(1);

    const p1 = await upsertCandidateProfile(env, user.id, {
      id: "profile-1",
      name: "Backend",
      roles: ["backend"],
      targetTitles: ["Backend Engineer"],
      skills: [{ name: "typescript", level: "advanced" }],
      experienceLevels: ["entry"],
      preferredLocations: ["Remote"],
    });
    expect(p1.isDefault).toBe(true);
    expect(p1.completeness).toBeGreaterThan(20);

    const p2 = await upsertCandidateProfile(env, user.id, {
      id: "profile-2",
      name: "ML",
      roles: ["ai_ml"],
      targetTitles: ["ML Engineer"],
      skills: ["python", "pytorch"],
      isDefault: false,
    });
    expect(p2.isDefault).toBe(false);

    const switched = await setDefaultCandidateProfile(env, user.id, "profile-2");
    expect(switched?.isDefault).toBe(true);
    const defaults = await listCandidateProfiles(env, user.id);
    expect(defaults.find((p) => p.id === "profile-1")?.isDefault).toBe(false);
    expect(defaults.find((p) => p.id === "profile-2")?.isDefault).toBe(true);

    const updated = await upsertCandidateProfile(env, user.id, {
      id: "profile-1",
      name: "Backend Updated",
    });
    expect(updated.name).toBe("Backend Updated");
    expect(updated.roles).toEqual(["backend"]);
    expect(updated.skills[0]?.name).toBe("typescript");

    expect(await deleteCandidateProfile(env, user.id, "profile-2")).toBe(true);
    expect((await getDefaultCandidateProfile(env, user.id)).id).toBe("profile-1");
    expect(await deleteCandidateProfile(env, user.id, "missing")).toBe(false);
  });

  it("enforces max profiles and serves authenticated profile routes", async () => {
    const { user, token } = await createUser(env);
    for (let i = 1; i <= 10; i += 1) {
      await upsertCandidateProfile(env, user.id, {
        id: `p-${i}`,
        name: `Profile ${i}`,
      });
    }
    await expect(
      upsertCandidateProfile(env, user.id, { id: "p-11", name: "Too many" }),
    ).rejects.toThrow("profile_limit_reached");

    const context = makeContext(mock, env);
    const listRes = await profilesLoader(
      loaderArgs(sessionRequest("/api/profiles", token), context),
    );
    expect(listRes.status).toBe(200);
    const body = (await listRes.json()) as { profiles: unknown[]; defaultProfileId: string };
    expect(body.profiles).toHaveLength(10);
    expect(body.defaultProfileId).toBe("p-1");

    const createRes = await profilesAction(
      actionArgs(
        sessionRequest("/api/profiles", token, {
          method: "POST",
          body: JSON.stringify({ profile: { name: "Route Profile", roles: ["frontend"] } }),
        }),
        context,
      ),
    );
    expect(createRes.status).toBe(409);

    const badOrigin = await profilesAction(
      actionArgs(
        new Request(`${ORIGIN}/api/profiles`, {
          method: "POST",
          headers: { origin: "https://evil.example", cookie: `jobot_session=${token}`, "content-type": "application/json" },
          body: JSON.stringify({ name: "X" }),
        }),
        context,
      ),
    );
    expect(badOrigin.status).toBe(403);
  });
});

describe("Phase 3A pipeline", () => {
  let mock: D1Mock;
  let env: Env;
  beforeEach(() => {
    mock = createD1Mock();
    env = makeEnv(mock);
  });
  afterEach(() => mock.close());

  it("tracks stages, snapshots, notes, counts, filtering, deletion", async () => {
    const { user } = await createUser(env);
    await insertJob(env, {
      id: "job-1",
      title: "Backend Engineer",
      company: "Acme",
      tagsJson: JSON.stringify(["typescript"]),
      tagsText: "typescript",
    });

    const initial = await upsertApplication(env, user.id, {
      jobId: "job-1",
      stage: "shortlisted",
      notes: "Interested",
    });
    expect(initial.stage).toBe("shortlisted");
    expect(initial.appliedAt).toBeNull();
    expect(initial.jobSnapshot.title).toBe("Backend Engineer");
    expect(initial.jobSnapshot.company).toBe("Acme");
    expect(initial.jobSnapshot.tags).toEqual(["typescript"]);

    const applied = await upsertApplication(env, user.id, {
      jobId: "job-1",
      stage: "applied",
      recruiterName: "Sam",
      recruiterContact: "sam@acme.test",
      followUpAt: "2026-02-01T00:00:00.000Z",
    });
    expect(applied.stage).toBe("applied");
    expect(applied.notes).toBe("Interested");
    expect(applied.recruiterName).toBe("Sam");
    expect(applied.appliedAt).not.toBeNull();
    expect(applied.followUpAt).toBe("2026-02-01T00:00:00.000Z");

    expect(await getPipelineCounts(env, user.id)).toEqual({
      discovered: 0,
      shortlisted: 0,
      applied: 1,
      assessment: 0,
      interviewing: 0,
      offer: 0,
      rejected: 0,
    });
    expect(await listApplications(env, user.id, { stage: "applied" })).toHaveLength(1);
    expect(await listApplications(env, user.id, { stage: "offer" })).toHaveLength(0);

    await expect(
      upsertApplication(env, user.id, { jobId: "missing", stage: "applied" }),
    ).rejects.toThrow("job_not_found");
    await expect(
      upsertApplication(env, user.id, { jobId: "job-1", stage: "nope" }),
    ).rejects.toThrow("invalid_pipeline_stage");

    expect(await deleteApplication(env, user.id, "job-1")).toBe(true);
    expect(await deleteApplication(env, user.id, "job-1")).toBe(false);
    expect((await getPipelineCounts(env, user.id)).applied).toBe(0);
  });

  it("serves authenticated pipeline routes", async () => {
    const { user, token } = await createUser(env);
    await insertJob(env, { id: "job-route" });
    const context = makeContext(mock, env);
    const postRes = await pipelineAction(
      actionArgs(
        sessionRequest("/api/pipeline", token, {
          method: "POST",
          body: JSON.stringify({ jobId: "job-route", stage: "shortlisted", notes: "Good fit" }),
        }),
        context,
      ),
    );
    expect(postRes.status).toBe(200);
    const postBody = (await postRes.json()) as { application: { stage: string } };
    expect(postBody.application.stage).toBe("shortlisted");

    const getRes = await pipelineLoader(
      loaderArgs(sessionRequest("/api/pipeline?stage=shortlisted", token), context),
    );
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as { applications: unknown[]; counts: { shortlisted: number } };
    expect(getBody.applications).toHaveLength(1);
    expect(getBody.counts.shortlisted).toBe(1);

    const delRes = await pipelineAction(
      actionArgs(
        sessionRequest("/api/pipeline?jobId=job-route", token, { method: "DELETE" }),
        context,
      ),
    );
    expect(delRes.status).toBe(200);
    expect(user.id).toBeTruthy();
  });
});

describe("Phase 3A feedback and matching personalization", () => {
  let mock: D1Mock;
  let env: Env;
  beforeEach(() => {
    mock = createD1Mock();
    env = makeEnv(mock);
  });
  afterEach(() => mock.close());

  it("records CRUD, aggregates adjustments, and changes transparent scores", async () => {
    const { user } = await createUser(env);
    await insertJob(env, {
      id: "job-good",
      title: "TypeScript Backend Engineer",
      company: "GoodCo",
      tagsJson: JSON.stringify(["typescript"]),
      tagsText: "typescript",
    });
    await insertJob(env, {
      id: "job-bad",
      title: "React Frontend Engineer",
      company: "BadCo",
      roleCategory: "frontend",
      tagsJson: JSON.stringify(["react"]),
      tagsText: "react",
    });

    expect(normalizeFeedbackSignal("wrong_tech")).toBe("wrong_tech");
    expect(normalizeFeedbackSignal("nope")).toBeNull();
    await expect(
      recordJobFeedback(env, user.id, "job-good", "nope"),
    ).rejects.toThrow("invalid_feedback_signal");

    await recordJobFeedback(env, user.id, "job-good", "relevant", { source: "test" });
    await recordJobFeedback(env, user.id, "job-bad", "wrong_tech", { company: "BadCo" });
    const list = await listUserFeedback(env, user.id);
    expect(list).toHaveLength(2);
    expect(list.find((item) => item.jobId === "job-bad")?.metadata).toEqual({
      company: "BadCo",
    });

    const adjustments = await loadFeedbackAdjustments(env, user.id);
    expect(adjustments.perJobFeedback["job-good"]).toBe("relevant");
    expect(adjustments.boostedTags).toContain("typescript");
    expect(adjustments.penalizedTags).toContain("react");
    expect(adjustments.penalizedCompanies).toContain("badco");
    expect(adjustments.summary).toContain("relevant");

    const profile = buildDefaultCandidateProfile({
      targetTitles: ["Backend Engineer"],
      roles: ["backend"],
      skills: [{ name: "typescript", level: "advanced" }],
    });
    const jobsRows = await getDb(env.DB).select().from(jobs);
    const good = jobsRows.find((job) => job.id === "job-good")!;
    const bad = jobsRows.find((job) => job.id === "job-bad")!;
    const baseGood = scoreJobForCandidate(good, profile);
    const boostedGood = scoreJobForCandidate(good, profile, { feedbackAdjustments: adjustments });
    expect(boostedGood.overallMatch).toBeGreaterThan(baseGood.overallMatch);
    expect(boostedGood.reasons.join(" ")).toContain("Feedback");
    const baseBad = scoreJobForCandidate(bad, profile);
    const penalizedBad = scoreJobForCandidate(bad, profile, { feedbackAdjustments: adjustments });
    expect(penalizedBad.overallMatch).toBeLessThan(baseBad.overallMatch);

    const bias = buildFeedbackProfileAdjustments([
      { jobId: "job-x", signal: "too_junior" },
      { jobId: "job-y", signal: "too_experienced" },
      { jobId: "job-z", signal: "too_junior" },
    ]);
    expect(bias.experienceBias).toBe(1);

    expect(await deleteJobFeedback(env, user.id, "job-good")).toBe(true);
    expect(await deleteJobFeedback(env, user.id, "job-good")).toBe(false);
    expect((await listUserFeedback(env, user.id)).map((f) => f.jobId)).toEqual(["job-bad"]);
  });

  it("serves feedback and resume analysis routes", async () => {
    const { user, token } = await createUser(env);
    await insertJob(env, {
      id: "job-resume",
      title: "TypeScript Backend Engineer",
      tagsJson: JSON.stringify(["typescript"]),
      tagsText: "typescript",
    });
    const context = makeContext(mock, env);
    const postRes = await feedbackAction(
      actionArgs(
        sessionRequest("/api/feedback", token, {
          method: "POST",
          body: JSON.stringify({ jobId: "job-resume", signal: "relevant", metadata: { source: "ui" } }),
        }),
        context,
      ),
    );
    expect(postRes.status).toBe(200);
    const feedbackBody = (await postRes.json()) as { feedback: { signal: string }; adjustments: { perJobFeedback: Record<string, string> } };
    expect(feedbackBody.feedback.signal).toBe("relevant");
    expect(feedbackBody.adjustments.perJobFeedback["job-resume"]).toBe("relevant");

    const getRes = await feedbackLoader(
      loaderArgs(sessionRequest("/api/feedback", token), context),
    );
    expect(getRes.status).toBe(200);
    expect(((await getRes.json()) as { feedback: unknown[] }).feedback).toHaveLength(1);

    const analyzeRes = await resumeAnalyzeAction(
      actionArgs(
        sessionRequest("/api/resume/analyze", token, {
          method: "POST",
          body: JSON.stringify({
            jobId: "job-resume",
            resumeText: "Skills: TypeScript, React\nProjects: Built a TypeScript API using Node.js",
          }),
        }),
        context,
      ),
    );
    expect(analyzeRes.status).toBe(200);
    const analyzeBody = (await analyzeRes.json()) as {
      analysis: { matchPercent: number };
      match: { overallMatch: number };
      parsedResume: { skills: string[] };
    };
    expect(analyzeBody.analysis.matchPercent).toBeGreaterThan(0);
    expect(analyzeBody.match.overallMatch).toBeGreaterThan(0);
    expect(analyzeBody.parsedResume.skills).toContain("typescript");

    expect(user.id).toBeTruthy();
  });
});

describe("Phase 3A radars, multi-query search, NL, and IC guard", () => {
  let mock: D1Mock;
  let env: Env;
  beforeEach(() => {
    mock = createD1Mock();
    env = makeEnv(mock);
  });
  afterEach(() => mock.close());

  it("adds India internships starter and round-trips extended radar fields", () => {
    const starter = STARTER_RADARS.find((radar) => radar.id === "starter-india-internships");
    expect(starter).toBeDefined();
    expect(starter?.filters.exp).toBe("beginner");
    expect(starter?.filters.regions).toEqual(["india"]);
    expect(starter?.filters.eligibleCountry).toBe("IN");
    expect(starter?.filters.roles).not.toContain("other");
    expect(starter?.filters.queries?.length).toBeGreaterThan(1);
    expect(starter?.filters.locations).toBeUndefined();

    const filters = normalizeFilters({
      ...emptyRadarFilters(),
      queries: ["rust", "distributed systems"],
      locations: ["Berlin", "Remote"],
      minMatchScore: 72,
      notifyNewMatches: true,
      lastScannedAt: "2026-01-02T00:00:00.000Z",
    });
    expect(filters.queries).toEqual(["rust", "distributed systems"]);
    expect(filters.locations).toEqual(["Berlin", "Remote"]);
    const cloned = cloneFilters(filters);
    expect(sameFilters(filters, cloned)).toBe(true);
    const params = radarFiltersToSearchParams(filters);
    expect(params.get("queries")).toBe("rust,distributed systems");
    expect(params.get("locations")).toBe("Berlin,Remote");
    expect(params.get("min_match_score")).toBe("72");
    expect(params.get("notify")).toBe("1");
    const restored = searchParamsToRadarFilters(params);
    expect(restored.queries).toEqual(filters.queries);
    expect(restored.locations).toEqual(filters.locations);
    expect(restored.minMatchScore).toBe(72);
    expect(restored.notifyNewMatches).toBe(true);
    expect(restored.lastScannedAt).toBe("2026-01-02T00:00:00.000Z");
    expect(normalizeFilters(emptyRadarFilters())).toEqual(emptyRadarFilters());
  });

  it("supports multi-query OR, multi-location OR, IC guard, and NL application", async () => {
    await insertJob(env, { id: "job-rust", title: "Rust Backend Engineer", location: "Berlin, Germany", tagsJson: JSON.stringify(["rust"]), tagsText: "rust" });
    await insertJob(env, { id: "job-go", title: "Go Backend Engineer", location: "Remote", tagsJson: JSON.stringify(["go"]), tagsText: "go" });
    await insertJob(env, { id: "job-react", title: "React Frontend Engineer", roleCategory: "frontend", location: "London, UK", tagsJson: JSON.stringify(["react"]), tagsText: "react" });
    await insertJob(env, { id: "job-manager", title: "Engineering Manager", location: "Remote", tagsJson: JSON.stringify(["management"]), tagsText: "management" });
    await insertJob(env, { id: "job-product-manager", title: "Product Manager", roleCategory: "product", location: "Remote", tagsJson: JSON.stringify([]), tagsText: "" });

    const db = getDb(env.DB);
    const multiQuery = await queryJobs(db, {
      ...parseJobsQuery(new URLSearchParams()),
      queries: ["rust", "go"],
    });
    expect(multiQuery.jobs.map((job) => job.id).sort()).toEqual(["job-go", "job-rust"]);

    const multiLocation = await queryJobs(db, {
      ...parseJobsQuery(new URLSearchParams()),
      locations: ["berlin", "remote"],
      role: "backend",
    });
    expect(multiLocation.jobs.map((job) => job.id)).toContain("job-rust");
    expect(multiLocation.jobs.map((job) => job.id)).toContain("job-go");

    const icBackend = await queryJobs(db, {
      ...parseJobsQuery(new URLSearchParams()),
      role: "backend",
    });
    const icIds = icBackend.jobs.map((job) => job.id);
    expect(icIds).toContain("job-rust");
    expect(icIds).not.toContain("job-manager");

    const parsed = parseJobsQuery(new URLSearchParams("nl=1&q=remote+backend+jobs+with+rust+and+salary"));
    expect(parsed.nl).toBe(true);
    const applied = applyNaturalLanguageQuery(parsed);
    expect(applied.input.q).toBeUndefined();
    expect(applied.input.mode).toBe("remote");
    expect(applied.input.role).toBe("backend");
    expect(applied.input.tags).toContain("rust");
    expect(applied.input.salaryOnly).toBe(true);
    expect(applied.parsedQuery.filters.role).toBe("backend");

    const explicitManager = await queryJobs(db, {
      ...parseJobsQuery(new URLSearchParams("q=engineering+manager")),
      role: "backend",
    });
    expect(explicitManager.jobs.map((job) => job.id)).toContain("job-manager");

    const icProfile = buildDefaultCandidateProfile({
      targetTitles: ["Backend Engineer"],
      roles: ["backend"],
      skills: [{ name: "typescript", level: "advanced" }],
      experienceLevels: ["entry"],
    });
    const jobsRows = await db.select().from(jobs);
    const managerJob = jobsRows.find((job) => job.id === "job-manager")!;
    const productJob = jobsRows.find((job) => job.id === "job-product-manager")!;
    const icJob = jobsRows.find((job) => job.id === "job-rust")!;
    expect(scoreJobForCandidate(managerJob, icProfile).eligibilityStatus).toBe("ineligible");
    expect(scoreJobForCandidate(productJob, icProfile).eligibilityStatus).toBe("ineligible");
    expect(scoreJobForCandidate(icJob, icProfile).eligibilityStatus).not.toBe("ineligible");

    const rustJob = jobsRows.find((job) => job.id === "job-rust")!;
    const goJob = jobsRows.find((job) => job.id === "job-go")!;
    const rustTokens = new Set("rust backend engineer berlin germany".split(" "));
    const filters = {
      ...emptyRadarFilters(),
      queries: ["rust", "go"],
      locations: ["berlin", "remote"],
    };
    expect(jobMatchesRadarFilters(rustJob, filters, Date.now(), ["rust"], rustTokens)).toBe(true);
    const goTokens = new Set("go backend engineer remote".split(" "));
    expect(jobMatchesRadarFilters(goJob, filters, Date.now(), ["go"], goTokens)).toBe(true);
    const reactTokens = new Set("react frontend engineer london uk".split(" "));
    const reactJob = jobsRows.find((job) => job.id === "job-react")!;
    expect(jobMatchesRadarFilters(reactJob, filters, Date.now(), ["react"], reactTokens)).toBe(false);
  });

  it("api/jobs supports NL and authenticated scored matches", async () => {
    const { user, token } = await createUser(env);
    await upsertCandidateProfile(env, user.id, {
      id: "match-profile",
      name: "Backend",
      roles: ["backend"],
      targetTitles: ["Backend Engineer"],
      skills: ["typescript"],
    });
    await insertJob(env, { id: "job-match", title: "TypeScript Backend Engineer", tagsJson: JSON.stringify(["typescript"]), tagsText: "typescript" });
    const context = makeContext(mock, env);

    const scoredRes = await jobsLoader(
      loaderArgs(sessionRequest("/api/jobs?scored=1", token), context),
    );
    expect(scoredRes.status).toBe(200);
    const scoredBody = (await scoredRes.json()) as {
      jobs: Array<{ id: string }>;
      matches: Record<string, { overallMatch: number; reasons: string[] }>;
    };
    expect(scoredBody.jobs.map((job) => job.id)).toContain("job-match");
    expect(scoredBody.matches["job-match"]?.overallMatch).toBeGreaterThan(0);

    const nlRes = await jobsLoader(
      loaderArgs(
        new Request(`${ORIGIN}/api/jobs?nl=1&q=remote+backend+typescript`, {
          headers: { origin: ORIGIN },
        }),
        context,
      ),
    );
    expect(nlRes.status).toBe(200);
    const nlBody = (await nlRes.json()) as {
      parsedQuery: { filters: { role?: string; mode?: string } };
      jobs: Array<{ id: string }>;
    };
    expect(nlBody.parsedQuery.filters.role).toBe("backend");
    expect(nlBody.parsedQuery.filters.mode).toBe("remote");
    expect(nlBody.jobs.map((job) => job.id)).toContain("job-match");
  });
});

describe("Phase 3A MCP tools", () => {
  let mock: D1Mock;
  let env: Env;
  let auth: McpAuth;
  let userId: string;
  beforeEach(async () => {
    mock = createD1Mock();
    env = makeEnv(mock);
    const created = await createUser(env);
    userId = created.user.id;
    const key = await createUserApiKey(env, userId, "Phase 3A");
    const authResult = await authenticateMcpRequest(
      new Request("https://jobot.example/mcp", {
        headers: { authorization: `Bearer ${key.token}`, accept: "application/json" },
      }),
      env,
      undefined,
    );
    auth = authResult as McpAuth;
  });
  afterEach(() => mock.close());

  it("executes new profile, pipeline, feedback, NL, and analysis tools", async () => {
    const now = new Date().toISOString();
    await insertJob(env, {
      id: "job-tool-1",
      title: "TypeScript Backend Engineer",
      company: "Acme",
      tagsJson: JSON.stringify(["typescript"]),
      tagsText: "typescript",
      postedAt: now,
      firstSeenAt: now,
    });

    const searched = (await executeToolCall(
      "discover_jobs_nl",
      { q: "remote backend typescript jobs" },
      auth,
      env,
    )) as { jobs: Array<{ id: string }>; parsed_query: { filters: { role?: string } } };
    expect(searched.jobs.map((job) => job.id)).toContain("job-tool-1");
    expect(searched.parsed_query.filters.role).toBe("backend");

    const savedProfile = (await executeToolCall(
      "upsert_candidate_profile",
      {
        id: "tool-profile",
        name: "Tool Profile",
        roles: ["backend"],
        target_titles: ["Backend Engineer"],
        skills: ["typescript"],
        is_default: true,
      },
      auth,
      env,
    )) as { profile: { id: string; roles: string[]; isDefault: boolean } };
    expect(savedProfile.profile.roles).toEqual(["backend"]);
    expect(savedProfile.profile.isDefault).toBe(true);

    const listedProfiles = (await executeToolCall(
      "list_candidate_profiles",
      {},
      auth,
      env,
    )) as { profiles: Array<{ id: string }>; default_profile_id: string };
    expect(listedProfiles.profiles.map((profile) => profile.id)).toContain("tool-profile");
    expect(listedProfiles.default_profile_id).toBe("tool-profile");

    const analysis = (await executeToolCall(
      "analyze_job_match",
      { job_id: "job-tool-1", resume_text: "Skills: TypeScript" },
      auth,
      env,
    )) as { analysis: { matchPercent: number }; match: { overallMatch: number } };
    expect(analysis.analysis.matchPercent).toBeGreaterThan(0);
    expect(analysis.match.overallMatch).toBeGreaterThan(0);

    const pipeline = (await executeToolCall(
      "update_pipeline_stage",
      { job_id: "job-tool-1", stage: "shortlisted", notes: "Interested" },
      auth,
      env,
    )) as { application: { stage: string; job_id: string }; counts: { shortlisted: number } };
    expect(pipeline.application.stage).toBe("shortlisted");
    expect(pipeline.application.job_id).toBe("job-tool-1");
    expect(pipeline.counts.shortlisted).toBe(1);

    const listedPipeline = (await executeToolCall(
      "list_pipeline",
      {},
      auth,
      env,
    )) as { applications: Array<{ job_id: string }>; counts: { shortlisted: number } };
    expect(listedPipeline.applications[0]?.job_id).toBe("job-tool-1");
    expect(listedPipeline.counts.shortlisted).toBe(1);

    const feedback = (await executeToolCall(
      "submit_job_feedback",
      { job_id: "job-tool-1", signal: "relevant" },
      auth,
      env,
    )) as { feedback: { job_id: string; signal: string }; adjustments: { perJobFeedback: Record<string, string> } };
    expect(feedback.feedback.signal).toBe("relevant");
    expect(feedback.adjustments.perJobFeedback["job-tool-1"]).toBe("relevant");
  });

  it("supports irrelevant/wrong_experience feedback aliases and familiar/learningSkills in candidate profiles", async () => {
    expect(normalizeFeedbackSignal("irrelevant")).toBe("not_relevant");
    expect(normalizeFeedbackSignal("wrong_experience")).toBe("too_experienced");

    const { user } = await createUser(env, "familiar");
    const saved = await upsertCandidateProfile(env, user.id, {
      id: "prof-familiar",
      name: "Familiar Profile",
      skills: [{ name: "Docker", level: "familiar" }],
      learningSkills: ["kubernetes", "rust"],
    });
    expect(saved.skills).toEqual([{ name: "Docker", level: "familiar" }]);
    expect(saved.learningSkills).toEqual(["kubernetes", "rust"]);

    const loaded = await listCandidateProfiles(env, user.id);
    const found = loaded.find((p) => p.id === "prof-familiar");
    expect(found?.skills).toEqual([{ name: "Docker", level: "familiar" }]);
    expect(found?.learningSkills).toEqual(["kubernetes", "rust"]);
  });
});

describe("feedback job id batching", () => {
  let mock: D1Mock;
  let env: Env;

  beforeEach(() => {
    mock = createD1Mock();
    env = makeEnv(mock);
  });

  afterEach(() => {
    mock.close();
  });

  it("loads adjustments for more than 120 job ids in <=80 id batches", async () => {
    const { user } = await createUser(env);
    const total = 130;
    for (let index = 0; index < total; index += 1) {
      const id = `job-batch-${index}`;
      await insertJob(env, {
        id,
        tagsJson: JSON.stringify(["typescript"]),
        tagsText: "typescript",
      });
      await recordJobFeedback(env, user.id, id, "relevant");
    }

    const adjustments = await loadFeedbackAdjustments(env, user.id);
    expect(Object.keys(adjustments.perJobFeedback)).toHaveLength(total);
    expect(adjustments.boostedTags).toContain("typescript");
  });
});
