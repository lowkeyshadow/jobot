import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { GoogleUserProfile } from "../lib/google-oauth";
import {
  clearUserHiddenJobs,
  deleteSessionByRequest,
  deleteUserAccount,
  deleteUserRadar,
  getSessionFromRequest,
  listUserSessions,
  loadUserSyncState,
  mergeLocalStateIntoUser,
  revokeOtherUserSessions,
  revokeUserSession,
  setUserJobState,
  updateUserProfile,
  upsertGoogleUserAndCreateSession,
  upsertUserRadar,
} from "../lib/session";
import { createD1Mock, type D1Mock } from "./d1Mock";

const PROFILE: GoogleUserProfile = {
  sub: "google-sub-1",
  email: "ada@example.com",
  emailVerified: true,
  name: "Ada Lovelace",
  avatarUrl: "https://example.com/avatar.png",
};

function makeEnv(mock: D1Mock): Env {
  return { DB: mock.d1 } as unknown as Env;
}

function makeContext() {
  const waiting: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => {
      waiting.push(promise);
    },
    passThroughOnException: () => {},
    props: {},
  } as unknown as ExecutionContext;
  return { ctx, waiting };
}

function sessionRequest(token?: string): Request {
  return new Request("https://jobot.example/api/account/sync", {
    headers: token ? { cookie: `jobot_session=${token}` } : undefined,
  });
}

function count(mock: D1Mock, table: string): number {
  const row = mock.raw
    .prepare(`SELECT COUNT(*) AS count FROM ${table}`)
    .get() as { count: number };
  return Number(row.count);
}

describe("session and account sync", () => {
  let mock: D1Mock;
  let env: Env;

  beforeEach(() => {
    mock = createD1Mock();
    env = makeEnv(mock);
  });

  afterEach(() => {
    mock.close();
  });

  it("performs no database reads when the session cookie is absent", async () => {
    const session = await getSessionFromRequest(sessionRequest(), env);
    expect(session).toBeNull();
    expect(mock.prepareCount()).toBe(0);
  });

  it("creates a hashed session and resolves the current user", async () => {
    const created = await upsertGoogleUserAndCreateSession(env, PROFILE, {
      userAgent: "vitest",
    });

    expect(created.user.email).toBe(PROFILE.email);
    expect(created.token).toHaveLength(43);

    const stored = mock.raw
      .prepare("SELECT token_hash FROM sessions WHERE id = ?")
      .get(created.sessionId) as { token_hash: string };
    expect(stored.token_hash).not.toBe(created.token);
    expect(stored.token_hash).toMatch(/^[0-9a-f]{64}$/);

    const current = await getSessionFromRequest(
      sessionRequest(created.token),
      env,
    );
    expect(current?.user.id).toBe(created.user.id);
    expect(current?.user.emailVerified).toBe(true);
  });

  it("upserts the same Google account idempotently", async () => {
    await upsertGoogleUserAndCreateSession(env, PROFILE);
    await upsertGoogleUserAndCreateSession(env, PROFILE);

    expect(count(mock, "users")).toBe(1);
    expect(count(mock, "oauth_accounts")).toBe(1);
    expect(count(mock, "sessions")).toBe(2);
  });

  it("ignores expired sessions", async () => {
    const created = await upsertGoogleUserAndCreateSession(env, PROFILE);
    mock.raw
      .prepare("UPDATE sessions SET expires_at = ? WHERE id = ?")
      .run("2000-01-01T00:00:00.000Z", created.sessionId);

    await expect(
      getSessionFromRequest(sessionRequest(created.token), env),
    ).resolves.toBeNull();
  });

  it("touches last_seen_at only when it is older than a day", async () => {
    const created = await upsertGoogleUserAndCreateSession(env, PROFILE);

    const fresh = makeContext();
    await getSessionFromRequest(sessionRequest(created.token), env, fresh.ctx);
    expect(fresh.waiting).toHaveLength(0);

    mock.raw
      .prepare("UPDATE sessions SET last_seen_at = ? WHERE id = ?")
      .run("2000-01-01T00:00:00.000Z", created.sessionId);

    const stale = makeContext();
    const current = await getSessionFromRequest(
      sessionRequest(created.token),
      env,
      stale.ctx,
    );
    expect(current).not.toBeNull();
    expect(stale.waiting).toHaveLength(1);
    await Promise.all(stale.waiting);

    const row = mock.raw
      .prepare("SELECT last_seen_at FROM sessions WHERE id = ?")
      .get(created.sessionId) as { last_seen_at: string };
    expect(row.last_seen_at).not.toBe("2000-01-01T00:00:00.000Z");
  });

  it("lists and revokes sessions for the signed-in user", async () => {
    const first = await upsertGoogleUserAndCreateSession(env, PROFILE);
    const second = await upsertGoogleUserAndCreateSession(env, PROFILE);
    const third = await upsertGoogleUserAndCreateSession(env, PROFILE);

    const sessions = await listUserSessions(env, first.user.id);
    expect(sessions).toHaveLength(3);

    await revokeUserSession(env, first.user.id, second.sessionId);
    expect(await listUserSessions(env, first.user.id)).toHaveLength(2);

    await revokeOtherUserSessions(env, first.user.id, third.sessionId);
    const remaining = await listUserSessions(env, first.user.id);
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.id).toBe(third.sessionId);
  });

  it("deletes the session referenced by the request cookie", async () => {
    const created = await upsertGoogleUserAndCreateSession(env, PROFILE);

    await expect(
      deleteSessionByRequest(sessionRequest(created.token), env),
    ).resolves.toBe(true);
    await expect(
      getSessionFromRequest(sessionRequest(created.token), env),
    ).resolves.toBeNull();
    await expect(deleteSessionByRequest(sessionRequest(), env)).resolves.toBe(
      false,
    );
  });

  it("updates profile theme and reports it in sync state", async () => {
    const created = await upsertGoogleUserAndCreateSession(env, PROFILE);
    await updateUserProfile(env, created.user.id, { theme: "light" });

    const state = await loadUserSyncState(env, created.user.id);
    expect(state.theme).toBe("light");
    expect(state.radars).toEqual([]);
  });

  it("merges local state idempotently while enforcing caps", async () => {
    const created = await upsertGoogleUserAndCreateSession(env, PROFILE);
    const radars = Array.from({ length: 60 }, (_, index) => ({
      id: `radar-${index}`,
      name: `Radar ${index}`,
      filters: { mode: "remote" as const, tags: ["typescript"], days: 7 },
      createdAt: new Date(1_700_000_000_000 + index * 1000).toISOString(),
    }));
    const savedIds = Array.from({ length: 2_100 }, (_, index) => `job-${index}`);

    await mergeLocalStateIntoUser(env, created.user.id, {
      radars,
      savedIds,
      hiddenIds: [],
      theme: "light",
    });
    await mergeLocalStateIntoUser(env, created.user.id, {
      radars,
      savedIds,
      hiddenIds: [],
      theme: "light",
    });

    expect(count(mock, "user_radars")).toBe(50);
    expect(count(mock, "user_job_states")).toBe(2_000);
    expect(mock.batchSizes.length).toBeGreaterThan(0);
    expect(mock.batchSizes.every((size) => size <= 50)).toBe(true);

    const state = await loadUserSyncState(env, created.user.id);
    expect(state.radars).toHaveLength(50);
    expect(state.savedIds).toHaveLength(2_000);
    expect(state.hiddenIds).toHaveLength(0);
    expect(state.theme).toBe("light");
    expect(state.radars[0]?.filters.mode).toBe("remote");
  });

  it("sets, switches and clears job states", async () => {
    const created = await upsertGoogleUserAndCreateSession(env, PROFILE);

    await setUserJobState(env, created.user.id, "job-1", "saved");
    let row = mock.raw
      .prepare("SELECT state FROM user_job_states WHERE user_id = ? AND job_id = ?")
      .get(created.user.id, "job-1") as { state: string };
    expect(row.state).toBe("saved");

    await setUserJobState(env, created.user.id, "job-1", "hidden");
    row = mock.raw
      .prepare("SELECT state FROM user_job_states WHERE user_id = ? AND job_id = ?")
      .get(created.user.id, "job-1") as { state: string };
    expect(row.state).toBe("hidden");

    await setUserJobState(env, created.user.id, "job-1", null);
    expect(count(mock, "user_job_states")).toBe(0);
  });

  it("clears only hidden job states", async () => {
    const created = await upsertGoogleUserAndCreateSession(env, PROFILE);
    await setUserJobState(env, created.user.id, "job-saved", "saved");
    await setUserJobState(env, created.user.id, "job-hidden", "hidden");

    await clearUserHiddenJobs(env, created.user.id);

    const rows = mock.raw
      .prepare("SELECT job_id, state FROM user_job_states WHERE user_id = ?")
      .all(created.user.id) as { job_id: string; state: string }[];
    expect(rows).toEqual([{ job_id: "job-saved", state: "saved" }]);
  });

  it("upserts and deletes a radar while enforcing the cap", async () => {
    const created = await upsertGoogleUserAndCreateSession(env, PROFILE);
    const radars = Array.from({ length: 50 }, (_, index) => ({
      id: `radar-${index}`,
      name: `Radar ${index}`,
      filters: {},
      createdAt: new Date(1_700_000_000_000 + index * 1000).toISOString(),
    }));
    await mergeLocalStateIntoUser(env, created.user.id, { radars });

    await upsertUserRadar(env, created.user.id, {
      id: "radar-extra",
      name: "Extra",
      filters: { mode: "hybrid" },
    });
    expect(count(mock, "user_radars")).toBe(50);

    await upsertUserRadar(env, created.user.id, {
      id: "radar-0",
      name: "Renamed radar",
      filters: { mode: "onsite" },
    });
    expect(count(mock, "user_radars")).toBe(50);
    const renamed = mock.raw
      .prepare("SELECT name, filters_json FROM user_radars WHERE id = ?")
      .get("radar-0") as { name: string; filters_json: string };
    expect(renamed.name).toBe("Renamed radar");
    expect(JSON.parse(renamed.filters_json).mode).toBe("onsite");

    await deleteUserRadar(env, created.user.id, "radar-0");
    expect(count(mock, "user_radars")).toBe(49);
  });

  it("deletes the account and all owned rows", async () => {
    const created = await upsertGoogleUserAndCreateSession(env, PROFILE);
    await setUserJobState(env, created.user.id, "job-1", "saved");
    await upsertUserRadar(env, created.user.id, {
      id: "radar-1",
      name: "Radar",
      filters: {},
    });

    await deleteUserAccount(env, created.user.id);

    expect(count(mock, "users")).toBe(0);
    expect(count(mock, "oauth_accounts")).toBe(0);
    expect(count(mock, "sessions")).toBe(0);
    expect(count(mock, "user_radars")).toBe(0);
    expect(count(mock, "user_job_states")).toBe(0);
  });

  it("prevents cross-user radar overwrite in upsertUserRadar", async () => {
    const alice = await upsertGoogleUserAndCreateSession(env, PROFILE);
    const bob = await upsertGoogleUserAndCreateSession(env, {
      sub: "google-sub-2",
      email: "bob@example.com",
      emailVerified: true,
      name: "Bob",
      avatarUrl: "https://example.com/bob.png",
    });

    await upsertUserRadar(env, alice.user.id, {
      id: "shared-radar-id",
      name: "Alice Radar",
      filters: { mode: "remote" },
    });

    await upsertUserRadar(env, bob.user.id, {
      id: "shared-radar-id",
      name: "Bob Hijack",
      filters: { mode: "onsite" },
    });

    const stored = mock.raw
      .prepare("SELECT user_id, name, filters_json FROM user_radars WHERE id = ?")
      .get("shared-radar-id") as {
      user_id: string;
      name: string;
      filters_json: string;
    };
    expect(stored.user_id).toBe(alice.user.id);
    expect(stored.name).toBe("Alice Radar");
    expect(JSON.parse(stored.filters_json).mode).toBe("remote");
  });

  it("deletes candidate_profiles, job_applications, and job_feedback in deleteUserAccount", async () => {
    const created = await upsertGoogleUserAndCreateSession(env, PROFILE);
    const now = new Date().toISOString();
    mock.raw
      .prepare(
        `INSERT INTO candidate_profiles (id, user_id, name, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run("prof-1", created.user.id, "Main", now, now);
    mock.raw
      .prepare(
        `INSERT INTO job_applications (user_id, job_id, profile_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(created.user.id, "job-1", "prof-1", now, now);
    mock.raw
      .prepare(
        `INSERT INTO job_feedback (user_id, job_id, signal, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(created.user.id, "job-1", "like", now, now);

    await deleteUserAccount(env, created.user.id);

    expect(count(mock, "candidate_profiles")).toBe(0);
    expect(count(mock, "job_applications")).toBe(0);
    expect(count(mock, "job_feedback")).toBe(0);
    expect(count(mock, "users")).toBe(0);
  });
});
