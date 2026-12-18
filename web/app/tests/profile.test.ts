import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { GoogleUserProfile } from "../lib/google-oauth";
import { loadUserInterests, saveUserInterests } from "../lib/interests";
import {
  mergeLocalStateIntoUser,
  setUserJobState,
  upsertGoogleUserAndCreateSession,
} from "../lib/session";
import { action, loader } from "../routes/profile";
import { createD1Mock, type D1Mock } from "./d1Mock";

const ORIGIN = "https://jobot.example";
const PROFILE: GoogleUserProfile = {
  sub: "google-sub-profile",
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

function count(mock: D1Mock, table: string): number {
  const row = mock.raw
    .prepare(`SELECT COUNT(*) AS count FROM ${table}`)
    .get() as { count: number };
  return Number(row.count);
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

function profileRequest(token?: string): Request {
  const headers = new Headers();
  if (token) {
    headers.set("cookie", `jobot_session=${token}`);
  }
  return new Request(`${ORIGIN}/profile`, { headers });
}

function formRequest(
  token: string,
  fields: Record<string, string | string[]>,
): Request {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(fields)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        body.append(key, item);
      }
    } else {
      body.append(key, value);
    }
  }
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

describe("/profile loader", () => {
  let mock: D1Mock;

  beforeEach(() => {
    mock = createD1Mock();
  });

  afterEach(() => {
    mock.close();
  });

  it("reports signed-out state and OAuth configuration", async () => {
    const { context } = makeContext(mock);
    const data = await loader(loaderArgs(profileRequest(), context));

    expect(data.user).toBeNull();
    expect(data.oauthConfigured).toBe(false);
    expect(data.authError).toBeNull();
  });

  it("detects configured OAuth and surfaces auth errors", async () => {
    const { context } = makeContext(mock, {
      GOOGLE_CLIENT_ID: "client-id",
      GOOGLE_CLIENT_SECRET: "client-secret",
      AUTH_SECRET: "auth-secret",
    });
    const request = new Request(
      `${ORIGIN}/profile?auth_error=invalid_state`,
    );
    const data = await loader(loaderArgs(request, context));

    expect(data.user).toBeNull();
    expect(data.oauthConfigured).toBe(true);
    expect(data.authError).toBe("invalid_state");
  });

  it("loads recommendations, saved jobs, sessions, and marks interests checked", async () => {
    const { context, env, waiting } = makeContext(mock);
    const created = await upsertGoogleUserAndCreateSession(env, PROFILE);

    insertJob(mock, {
      id: "job-rec",
      company: "Acme",
      title: "Senior Backend Engineer",
      roleCategory: "backend",
      experienceLevel: "senior",
      tags: ["typescript", "rust"],
      salaryMin: 120_000,
      firstSeenAt: new Date().toISOString(),
    });
    insertJob(mock, {
      id: "job-saved",
      company: "Globex",
      title: "Platform Engineer",
      roleCategory: "devops",
      experienceLevel: "senior",
      tags: ["kubernetes"],
      salaryMin: 130_000,
      firstSeenAt: new Date().toISOString(),
    });

    await saveUserInterests(env, created.user.id, {
      roles: ["backend"],
      skills: ["typescript"],
      companies: ["acme"],
    });
    await setUserJobState(env, created.user.id, "job-saved", "saved");

    const data = await loader(
      loaderArgs(profileRequest(created.token), context),
    );

    if (!data.user) {
      throw new Error("expected signed-in loader data");
    }

    expect(data.user.email).toBe(PROFILE.email);
    expect(data.currentSessionId).toBe(created.sessionId);
    expect(data.savedJobs.map((entry) => entry.job.id)).toEqual(["job-saved"]);
    expect(data.recommendations.map((entry) => entry.job.id)).toContain(
      "job-rec",
    );
    expect(data.recommendedCompanies.length).toBeGreaterThanOrEqual(1);
    expect(data.recommendedCompanies[0]?.company).toBe("Acme");
    expect(data.recommendedCompanies[0]?.matchCount).toBe(1);
    expect(data.recommendedCompanies[0]?.isWatched).toBe(true);
    expect(data.sessions).toHaveLength(1);
    expect(data.syncState.savedIds).toEqual(["job-saved"]);

    await Promise.all(waiting);
    const interests = await loadUserInterests(env, created.user.id);
    expect(interests.lastCheckedAt).not.toBeNull();
  });
});

describe("/profile action", () => {
  let mock: D1Mock;

  beforeEach(() => {
    mock = createD1Mock();
  });

  afterEach(() => {
    mock.close();
  });

  it("saves interests submitted from the editor", async () => {
    const { context, env } = makeContext(mock);
    const created = await upsertGoogleUserAndCreateSession(env, PROFILE);

    const response = await action(
      actionArgs(
        formRequest(created.token, {
          intent: "save_interests",
          roles: ["backend", "platform_does_not_exist"],
          workModes: ["remote"],
          regions: ["india"],
          experienceLevels: ["senior"],
          skills: "TypeScript, rust",
          companies: "Acme, Globex",
          salaryOnly: "1",
        }),
        context,
      ),
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/profile");

    const interests = await loadUserInterests(env, created.user.id);
    expect(interests.roles).toEqual(["backend"]);
    expect(interests.workModes).toEqual(["remote"]);
    expect(interests.regions).toEqual(["india"]);
    expect(interests.experienceLevels).toEqual(["senior"]);
    expect(interests.skills).toEqual(["typescript", "rust"]);
    expect(interests.companies).toEqual(["acme", "globex"]);
    expect(interests.salaryOnly).toBe(true);
  });

  it("saves excluded skills from comma-separated input", async () => {
    const { context, env } = makeContext(mock);
    const created = await upsertGoogleUserAndCreateSession(env, PROFILE);

    const response = await action(
      actionArgs(
        formRequest(created.token, {
          intent: "save_interests",
          skills: "typescript, rust",
          excludedSkills: "cobol, legacy",
          tab: "settings",
        }),
        context,
      ),
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/profile?tab=settings");

    const interests = await loadUserInterests(env, created.user.id);
    expect(interests.skills).toEqual(["typescript", "rust"]);
    expect(interests.excludedSkills).toEqual(["cobol", "legacy"]);
  });

  it("parses excludedSkills from repeated form fields", async () => {
    const { context, env } = makeContext(mock);
    const created = await upsertGoogleUserAndCreateSession(env, PROFILE);

    const response = await action(
      actionArgs(
        formRequest(created.token, {
          intent: "save_interests",
          excludedSkills: ["cobol", "legacy"],
          tab: "settings",
        }),
        context,
      ),
    );

    expect(response.status).toBe(302);

    const interests = await loadUserInterests(env, created.user.id);
    expect(interests.excludedSkills).toEqual(["cobol", "legacy"]);
  });

  it("imports interests from saved radars", async () => {
    const { context, env } = makeContext(mock);
    const created = await upsertGoogleUserAndCreateSession(env, PROFILE);

    await mergeLocalStateIntoUser(env, created.user.id, {
      radars: [
        {
          id: "radar-remote-rust",
          name: "Remote Rust",
          filters: {
            mode: "remote",
            role: "backend",
            region: "india",
            exp: "senior",
            tags: ["rust", "typescript"],
            days: 7,
          },
          createdAt: new Date().toISOString(),
        },
      ],
    });

    const response = await action(
      actionArgs(
        formRequest(created.token, { intent: "import_from_radars" }),
        context,
      ),
    );

    expect(response.headers.get("location")).toBe("/profile");

    const interests = await loadUserInterests(env, created.user.id);
    expect(interests.roles).toEqual(["backend"]);
    expect(interests.workModes).toEqual(["remote"]);
    expect(interests.regions).toEqual(["india"]);
    expect(interests.experienceLevels).toEqual(["senior"]);
    expect(interests.skills).toEqual(["rust", "typescript"]);
  });

  it("deletes the account only when DELETE is confirmed", async () => {
    const { context, env } = makeContext(mock);
    const created = await upsertGoogleUserAndCreateSession(env, PROFILE);
    await setUserJobState(env, created.user.id, "job-1", "saved");

    const rejected = await action(
      actionArgs(
        formRequest(created.token, {
          intent: "delete_account",
          confirm: "delete",
        }),
        context,
      ),
    );
    expect(rejected.headers.get("location")).toBe(
      "/profile?delete_error=confirm",
    );
    expect(count(mock, "users")).toBe(1);

    const response = await action(
      actionArgs(
        formRequest(created.token, {
          intent: "delete_account",
          confirm: "DELETE",
        }),
        context,
      ),
    );

    expect(response.headers.get("location")).toBe("/?account_deleted=1");
    expect(response.headers.get("set-cookie")).toContain("jobot_session=");
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(count(mock, "users")).toBe(0);
    expect(count(mock, "user_job_states")).toBe(0);
    expect(count(mock, "sessions")).toBe(0);
  });
});

describe("/profile action tab preservation", () => {
  let mock: D1Mock;

  beforeEach(() => {
    mock = createD1Mock();
  });

  afterEach(() => {
    mock.close();
  });

  it("redirects to /profile when no tab is provided", async () => {
    const { context, env } = makeContext(mock);
    const created = await upsertGoogleUserAndCreateSession(env, PROFILE);

    insertJob(mock, {
      id: "job-1",
      company: "Acme",
      title: "Engineer",
      roleCategory: "backend",
      firstSeenAt: new Date().toISOString(),
    });

    const response = await action(
      actionArgs(
        formRequest(created.token, {
          intent: "save_job",
          jobId: "job-1",
        }),
        context,
      ),
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/profile");
  });

  it("preserves ?tab=recommended on redirect when tab=recommended is provided", async () => {
    const { context, env } = makeContext(mock);
    const created = await upsertGoogleUserAndCreateSession(env, PROFILE);

    insertJob(mock, {
      id: "job-1",
      company: "Acme",
      title: "Engineer",
      roleCategory: "backend",
      firstSeenAt: new Date().toISOString(),
    });

    const response = await action(
      actionArgs(
        formRequest(created.token, {
          intent: "save_job",
          jobId: "job-1",
          tab: "recommended",
        }),
        context,
      ),
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/profile?tab=recommended");
  });

  it("preserves ?tab=saved on redirect when tab=saved is provided", async () => {
    const { context, env } = makeContext(mock);
    const created = await upsertGoogleUserAndCreateSession(env, PROFILE);

    insertJob(mock, {
      id: "job-1",
      company: "Acme",
      title: "Engineer",
      roleCategory: "backend",
      firstSeenAt: new Date().toISOString(),
    });
    await setUserJobState(env, created.user.id, "job-1", "saved");

    const response = await action(
      actionArgs(
        formRequest(created.token, {
          intent: "unsave_job",
          jobId: "job-1",
          tab: "saved",
        }),
        context,
      ),
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/profile?tab=saved");
  });

  it("preserves ?tab=settings on redirect when tab=settings is provided", async () => {
    const { context, env } = makeContext(mock);
    const created = await upsertGoogleUserAndCreateSession(env, PROFILE);

    const response = await action(
      actionArgs(
        formRequest(created.token, {
          intent: "save_interests",
          roles: ["backend"],
          workModes: ["remote"],
          regions: ["us"],
          experienceLevels: ["mid"],
          skills: "typescript",
          companies: "acme",
          tab: "settings",
        }),
        context,
      ),
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/profile?tab=settings");
  });

  it("ignores invalid tab values and redirects to /profile", async () => {
    const { context, env } = makeContext(mock);
    const created = await upsertGoogleUserAndCreateSession(env, PROFILE);

    insertJob(mock, {
      id: "job-1",
      company: "Acme",
      title: "Engineer",
      roleCategory: "backend",
      firstSeenAt: new Date().toISOString(),
    });

    const response = await action(
      actionArgs(
        formRequest(created.token, {
          intent: "save_job",
          jobId: "job-1",
          tab: "invalid",
        }),
        context,
      ),
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/profile");
  });
});
