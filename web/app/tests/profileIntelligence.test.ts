import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { GoogleUserProfile } from "../lib/google-oauth";
import { recordJobFeedback } from "../lib/feedback";
import { saveUserInterests } from "../lib/interests";
import { computeProfileCompleteness } from "../lib/matching";
import { upsertApplication } from "../lib/pipeline";
import { upsertCandidateProfile } from "../lib/profiles";
import { parseResumeText } from "../lib/resumeAnalysis";
import {
  setUserJobState,
  upsertGoogleUserAndCreateSession,
} from "../lib/session";
import { action, loader } from "../routes/profile";
import { createD1Mock, type D1Mock } from "./d1Mock";

const ORIGIN = "https://jobot.example";
const PROFILE: GoogleUserProfile = {
  sub: "google-sub-profile-intelligence",
  email: "ada.intelligence@example.com",
  emailVerified: true,
  name: "Ada Lovelace",
  avatarUrl: "https://example.com/ada.png",
};

function insertJob(mock: D1Mock, id: string): void {
  const now = new Date().toISOString();
  const tags = ["typescript", "react"];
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
      id,
      `hash-${id}`,
      "greenhouse",
      "",
      "Acme",
      "acme",
      "Full-stack Developer",
      "Remote, India",
      "remote",
      "india",
      "backend",
      "mid",
      JSON.stringify(tags),
      tags.join(" "),
      120000,
      null,
      "USD",
      `https://example.com/apply/${id}`,
      "",
      "",
      "",
      now,
      now,
      now,
      1,
    );
}

function makeContext(mock: D1Mock) {
  const waiting: Promise<unknown>[] = [];
  const env = { DB: mock.d1 } as unknown as Env;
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

function profileRequest(token?: string): Request {
  const headers = new Headers();
  if (token) {
    headers.set("cookie", `jobot_session=${token}`);
  }
  return new Request(`${ORIGIN}/profile`, { headers });
}

function formRequest(
  token: string,
  fields: Record<string, string>,
): Request {
  const body = new URLSearchParams(fields);
  return new Request(`${ORIGIN}/profile`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      origin: ORIGIN,
      cookie: `jobot_session=${token}`,
    },
    body: body.toString(),
  });
}

function loaderArgs(request: Request, context: unknown) {
  return { request, params: {}, context } as unknown as Parameters<
    typeof loader
  >[0];
}

function actionArgs(request: Request, context: unknown) {
  return { request, params: {}, context } as unknown as Parameters<
    typeof action
  >[0];
}

async function seedUser(mock: D1Mock) {
  const { env, context, waiting } = makeContext(mock);
  const created = await upsertGoogleUserAndCreateSession(env, PROFILE);
  insertJob(mock, "job-intel-1");
  await saveUserInterests(env, created.user.id, {
    roles: ["backend"],
    workModes: ["remote"],
    regions: ["india"],
    skills: ["typescript"],
    companies: ["acme"],
  });
  await setUserJobState(env, created.user.id, "job-intel-1", "saved");
  const profile = await upsertCandidateProfile(env, created.user.id, {
    id: "career-fullstack",
    name: "Full-stack Developer",
    targetTitles: ["Full-stack Developer"],
    roles: ["backend"],
    workModes: ["remote"],
    regions: ["india"],
    preferredLocations: ["Dehradun", "Rishikesh", "Remote India"],
    experienceLevels: ["entry", "junior_mid", "mid"],
    yearsExperience: 1,
    educationLevel: "bachelors",
    degree: "B.Tech in Computer Science",
    graduationYear: 2026,
    skills: [{ name: "typescript", level: "advanced" }],
    projects: [
      {
        name: "Jobot Tracker",
        summary: "TypeScript dashboard",
        tech: ["typescript"],
      },
    ],
    links: { github: "https://github.com/ada" },
  });
  await upsertApplication(env, created.user.id, {
    jobId: "job-intel-1",
    stage: "shortlisted",
    notes: "Looks relevant",
  });
  await recordJobFeedback(env, created.user.id, "job-intel-1", "relevant", {
    source: "test",
  });
  return { env, context, waiting, created, profile };
}

describe("profile intelligence loader", () => {
  let mock: D1Mock;

  beforeEach(() => {
    mock = createD1Mock();
  });

  afterEach(() => {
    mock.close();
  });

  it("loads profiles, default profile, pipeline, feedback, and match scores alongside legacy fields", async () => {
    const { context, created, profile } = await seedUser(mock);

    const data = await loader(
      loaderArgs(profileRequest(created.token), context),
    );

    if (!data.user) {
      throw new Error("expected signed-in loader data");
    }

    // Legacy fields preserved for profile.test.ts.
    expect(data.user.email).toBe(PROFILE.email);
    expect(data.savedJobs.map((entry) => entry.job.id)).toEqual([
      "job-intel-1",
    ]);
    expect(data.recommendations.map((entry) => entry.job.id)).toContain(
      "job-intel-1",
    );
    expect(data.recommendedCompanies.length).toBeGreaterThanOrEqual(0);
    expect(data.interests.roles).toEqual(["backend"]);
    expect(data.syncState.savedIds).toEqual(["job-intel-1"]);
    expect(data.sessions).toHaveLength(1);
    expect(data.apiKeys).toEqual([]);
    expect(data.oauthConnections).toEqual([]);
    expect(data.mcpUrl).toBe(`${ORIGIN}/mcp`);

    // New intelligence fields.
    expect(data.profiles.map((entry) => entry.id)).toContain(profile.id);
    const loadedProfile = data.profiles.find(
      (entry) => entry.id === "career-fullstack",
    );
    expect(loadedProfile?.name).toBe("Full-stack Developer");
    expect(loadedProfile?.isDefault).toBe(true);
    expect(loadedProfile?.preferredLocations).toContain("Dehradun");
    expect(loadedProfile?.preferredLocations).toContain("Remote India");
    expect(data.defaultProfile.id).toBe("career-fullstack");
    expect(data.defaultProfile.isDefault).toBe(true);
    expect(computeProfileCompleteness(data.defaultProfile)).toBeGreaterThan(0);

    expect(data.pipelineCounts.shortlisted).toBe(1);
    expect(data.pipelineCounts.applied).toBe(0);
    expect(data.applications).toHaveLength(1);
    expect(data.applications[0]?.jobId).toBe("job-intel-1");
    expect(data.applications[0]?.stage).toBe("shortlisted");
    expect(data.applications[0]?.jobSnapshot.title).toBe(
      "Full-stack Developer",
    );

    expect(data.feedbackAdjustments.perJobFeedback["job-intel-1"]).toBe(
      "relevant",
    );
    expect(data.feedbackAdjustments.boostedTags).toContain("typescript");

    const score = data.matchScores["job-intel-1"];
    expect(score).toBeDefined();
    expect(score?.overallMatch).toBeGreaterThan(0);
    expect(score?.overallMatch).toBeLessThanOrEqual(100);
    expect(score?.skillsMatch).toBeGreaterThan(0);
    expect(score?.experienceMatch).toBeGreaterThanOrEqual(0);
    expect(score?.locationMatch).toBeGreaterThanOrEqual(0);
    expect(["eligible", "stretch", "ineligible"]).toContain(
      score?.eligibilityStatus,
    );
    expect(Array.isArray(score?.missingRequiredSkills)).toBe(true);
    expect(Array.isArray(score?.missingOptionalSkills)).toBe(true);
    expect(score?.reasons.length).toBeGreaterThan(0);
  });

  it("returns empty intelligence defaults for a new signed-in user", async () => {
    const { env, context } = makeContext(mock);
    const created = await upsertGoogleUserAndCreateSession(env, PROFILE);

    const data = await loader(
      loaderArgs(profileRequest(created.token), context),
    );

    if (!data.user) {
      throw new Error("expected signed-in loader data");
    }
    expect(data.profiles.length).toBeGreaterThanOrEqual(1);
    expect(data.defaultProfile.id).toBeTruthy();
    expect(data.applications).toEqual([]);
    expect(data.pipelineCounts).toEqual({
      discovered: 0,
      shortlisted: 0,
      applied: 0,
      assessment: 0,
      interviewing: 0,
      offer: 0,
      rejected: 0,
    });
    expect(data.matchScores).toEqual({});
    expect(data.feedbackAdjustments.perJobFeedback).toEqual({});
  });

  it("preserves profiles and pipeline tabs on action redirects while ignoring invalid tabs", async () => {
    const { context, created } = await seedUser(mock);

    const profilesResponse = await action(
      actionArgs(
        formRequest(created.token, {
          intent: "save_job",
          jobId: "job-intel-1",
          tab: "profiles",
        }),
        context,
      ),
    );
    expect(profilesResponse.headers.get("location")).toBe(
      "/profile?tab=profiles",
    );

    const pipelineResponse = await action(
      actionArgs(
        formRequest(created.token, {
          intent: "save_job",
          jobId: "job-intel-1",
          tab: "pipeline",
        }),
        context,
      ),
    );
    expect(pipelineResponse.headers.get("location")).toBe(
      "/profile?tab=pipeline",
    );

    const invalidResponse = await action(
      actionArgs(
        formRequest(created.token, {
          intent: "save_job",
          jobId: "job-intel-1",
          tab: "invalid",
        }),
        context,
      ),
    );
    expect(invalidResponse.headers.get("location")).toBe("/profile");
  });
});

describe("resume parsing used by the career tab", () => {
  it("extracts only what is present in the resume text", () => {
    const parsed = parseResumeText(
      [
        "Ada Lovelace — Full-stack Developer",
        "Skills: TypeScript, React, Node.js",
        "Education",
        "B.Tech in Computer Science, Graduation 2026",
        "Projects",
        "- Jobot Tracker — TypeScript dashboard https://github.com/ada/jobot",
        "Internships",
        "Frontend Intern at Acme Jun 2025 - Aug 2025",
        "Links: https://github.com/ada https://www.linkedin.com/in/ada",
      ].join("\n"),
    );

    expect(parsed.skills).toContain("typescript");
    expect(parsed.educationLevel).toBe("bachelors");
    expect(parsed.degree).toContain("B.Tech");
    expect(parsed.graduationYear).toBe(2026);
    expect(parsed.targetTitles).toContain("Full Stack Developer");
    expect(parsed.projects.length).toBeGreaterThanOrEqual(1);
    expect(parsed.projects[0]?.name).toContain("Jobot Tracker");
    expect(parsed.internships.length).toBeGreaterThanOrEqual(1);
    expect(parsed.internships[0]?.type).toBe("internship");
    expect(parsed.links.github).toContain("github.com/ada");
    expect(parsed.links.linkedin).toContain("linkedin.com/in/ada");
  });

  it("returns empty parse results for empty text without fabricating fields", () => {
    const parsed = parseResumeText("");
    expect(parsed.skills).toEqual([]);
    expect(parsed.projects).toEqual([]);
    expect(parsed.internships).toEqual([]);
    expect(parsed.graduationYear).toBeNull();
    expect(parsed.degree).toBe("");
  });
});

describe("profile intelligence component wiring", () => {
  const read = (relative: string) =>
    readFileSync(new URL(relative, import.meta.url), "utf8");

  it("keeps career and pipeline subcomponents wired to their APIs", () => {
    const profile = read("../routes/profile.tsx");
    const career = read("../components/ProfileCareerTab.tsx");
    const pipeline = read("../components/ProfilePipelineTab.tsx");

    expect(profile).toContain("listCandidateProfiles");
    expect(profile).toContain("getDefaultCandidateProfile");
    expect(profile).toContain("listApplications");
    expect(profile).toContain("getPipelineCounts");
    expect(profile).toContain("loadFeedbackAdjustments");
    expect(profile).toContain("scoreJobForCandidate");
    expect(profile).toContain("Career Profiles");
    expect(profile).toContain('"pipeline"');
    expect(profile).toContain("Shortlist");
    expect(profile).toContain("/api/pipeline");
    expect(profile).toContain("/api/feedback");
    expect(profile).toContain("Overall");
    expect(profile).toContain("Match reasons");

    expect(career).toContain("Profile Completeness");
    expect(career).toContain("Parse Resume");
    expect(career).toContain("parseResumeText");
    expect(career).toContain("/api/profiles");
    expect(career).toContain("Set Default");
    expect(career).toContain("New Profile");
    expect(career).toContain("Dehradun");

    expect(pipeline).toContain("Discovered");
    expect(pipeline).toContain("Shortlisted");
    expect(pipeline).toContain("Interviewing");
    expect(pipeline).toContain("Offers");
    expect(pipeline).toContain("/api/pipeline");
  });
});
