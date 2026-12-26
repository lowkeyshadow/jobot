import { and, desc, eq, gt, ne, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { getDb, type Database } from "../db/queries";
import {
  candidateProfiles,
  jobApplications,
  jobFeedback,
  oauthAccounts,
  oauthAccessTokens,
  oauthAuthorizationCodes,
  sessions,
  userApiKeys,
  userInterests,
  userJobStates,
  userRadars,
  users,
  type SessionRow,
  type UserRadarRow,
  type UserRow,
} from "../db/schema";
import {
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  randomToken,
  readCookie,
  sha256Hex,
  type GoogleUserProfile,
} from "./google-oauth";
import {
  normalizeFilters,
  type Radar,
  type RadarFilters,
  type ThemeMode,
} from "./radars";

const MAX_RADARS = 50;
const MAX_JOB_STATES = 2_000;
const BATCH_STATEMENT_LIMIT = 50;
const TOUCH_INTERVAL_MS = 24 * 60 * 60 * 1000;
const RADAR_ID_PATTERN = /^[A-Za-z0-9:._-]{1,128}$/;

export type JobState = "saved" | "hidden";

export interface CurrentSession {
  token: string;
  session: SessionRow;
  user: UserRow;
}

export interface PublicSession {
  id: string;
  createdAt: string;
  expiresAt: string;
  lastSeenAt: string;
  userAgent: string;
}

export interface UserSyncState {
  radars: Radar[];
  savedIds: string[];
  hiddenIds: string[];
  theme: ThemeMode;
}

export interface MergeStateInput {
  radars?: ReadonlyArray<{
    id?: unknown;
    name?: unknown;
    filters?: unknown;
    createdAt?: unknown;
  }>;
  savedIds?: readonly string[];
  hiddenIds?: readonly string[];
  theme?: ThemeMode | null;
}

export interface RadarInput {
  id: string;
  name: string;
  filters: unknown;
  createdAt?: string;
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  if (items.length === 0) {
    return [];
  }
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

async function runBatches(
  db: Database,
  statements: BatchItem<"sqlite">[],
): Promise<void> {
  for (const batch of chunk(statements, BATCH_STATEMENT_LIMIT)) {
    await db.batch(batch as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]]);
  }
}

function normalizeRadarName(value: unknown): string {
  if (typeof value !== "string") {
    return "Custom radar";
  }
  return (
    value
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80) || "Custom radar"
  );
}

function normalizeRadarId(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const id = value.trim();
  return RADAR_ID_PATTERN.test(id) ? id : null;
}

function normalizeCreatedAt(value: unknown, fallback: string): string {
  if (typeof value === "string" && !Number.isNaN(Date.parse(value))) {
    return value.slice(0, 64);
  }
  return fallback;
}

function parseFiltersJson(value: string): RadarFilters {
  try {
    return normalizeFilters(JSON.parse(value));
  } catch {
    return normalizeFilters(null);
  }
}

function toRadar(row: UserRadarRow): Radar {
  const filters = parseFiltersJson(row.filtersJson);
  return {
    id: row.id,
    name: row.name,
    filters,
    builtin: false,
    createdAt: row.createdAt,
    ...(filters.notifyNewMatches !== undefined
      ? { notifyNewMatches: filters.notifyNewMatches }
      : {}),
    ...(filters.lastScannedAt ? { lastScannedAt: filters.lastScannedAt } : {}),
  };
}

function toRadarRow(
  userId: string,
  radar: { id: string; name: string; filters: unknown; createdAt: string },
): typeof userRadars.$inferInsert {
  return {
    id: radar.id,
    userId,
    name: normalizeRadarName(radar.name),
    filtersJson: JSON.stringify(normalizeFilters(radar.filters)),
    createdAt: radar.createdAt,
    updatedAt: radar.createdAt,
  };
}

function collectJobStates(
  savedIds: readonly string[],
  hiddenIds: readonly string[],
): Map<string, JobState> {
  const states = new Map<string, JobState>();
  for (const id of savedIds) {
    if (typeof id === "string" && id.length > 0 && id.length <= 128) {
      states.set(id, "saved");
    }
    if (states.size >= MAX_JOB_STATES) {
      return states;
    }
  }
  for (const id of hiddenIds) {
    if (typeof id === "string" && id.length > 0 && id.length <= 128) {
      states.set(id, "hidden");
    }
    if (states.size >= MAX_JOB_STATES) {
      return states;
    }
  }
  return states;
}

export async function getSessionFromRequest(
  request: Request,
  env: Env,
  ctx?: ExecutionContext,
): Promise<CurrentSession | null> {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token) {
    return null;
  }

  const tokenHash = await sha256Hex(token);
  const db = getDb(env.DB);
  const now = new Date();
  const nowIso = now.toISOString();

  const rows = await db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(
      and(
        eq(sessions.tokenHash, tokenHash),
        gt(sessions.expiresAt, nowIso),
      ),
    )
    .limit(1);

  const row = rows[0];
  if (!row) {
    return null;
  }

  const lastSeen = Date.parse(row.session.lastSeenAt);
  if (
    ctx &&
    (!Number.isFinite(lastSeen) || now.getTime() - lastSeen > TOUCH_INTERVAL_MS)
  ) {
    ctx.waitUntil(
      db
        .update(sessions)
        .set({ lastSeenAt: nowIso })
        .where(eq(sessions.id, row.session.id)),
    );
  }

  return { token, session: row.session, user: row.user };
}

export async function upsertGoogleUserAndCreateSession(
  env: Env,
  profile: GoogleUserProfile,
  options: { userAgent?: string; now?: Date } = {},
): Promise<{ token: string; sessionId: string; user: UserRow }> {
  const db = getDb(env.DB);
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const userAgent = (options.userAgent ?? "").slice(0, 512);

  await db
    .insert(users)
    .values({
      id: crypto.randomUUID(),
      email: profile.email,
      emailVerified: profile.emailVerified,
      name: profile.name,
      avatarUrl: profile.avatarUrl,
      theme: "dark",
      createdAt: nowIso,
      updatedAt: nowIso,
      lastLoginAt: nowIso,
    })
    .onConflictDoUpdate({
      target: users.email,
      set: {
        emailVerified: profile.emailVerified,
        name: profile.name,
        avatarUrl: profile.avatarUrl,
        updatedAt: nowIso,
        lastLoginAt: nowIso,
      },
    });

  const userRows = await db
    .select()
    .from(users)
    .where(eq(users.email, profile.email))
    .limit(1);
  const user = userRows[0];
  if (!user) {
    throw new Error("user_upsert_failed");
  }

  await db
    .insert(oauthAccounts)
    .values({
      id: crypto.randomUUID(),
      userId: user.id,
      provider: "google",
      providerAccountId: profile.sub,
      email: profile.email,
      createdAt: nowIso,
      updatedAt: nowIso,
    })
    .onConflictDoUpdate({
      target: [oauthAccounts.provider, oauthAccounts.providerAccountId],
      set: {
        userId: user.id,
        email: profile.email,
        updatedAt: nowIso,
      },
    });

  const token = randomToken(32);
  const tokenHash = await sha256Hex(token);
  const sessionId = crypto.randomUUID();
  const expiresAt = new Date(
    now.getTime() + SESSION_TTL_SECONDS * 1000,
  ).toISOString();

  await db.insert(sessions).values({
    id: sessionId,
    userId: user.id,
    tokenHash,
    expiresAt,
    createdAt: nowIso,
    lastSeenAt: nowIso,
    userAgent,
  });

  return { token, sessionId, user };
}

export async function deleteSessionByRequest(
  request: Request,
  env: Env,
): Promise<boolean> {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token) {
    return false;
  }
  const tokenHash = await sha256Hex(token);
  const deleted = await getDb(env.DB)
    .delete(sessions)
    .where(eq(sessions.tokenHash, tokenHash))
    .returning({ id: sessions.id });
  return deleted.length > 0;
}

export async function listUserSessions(
  env: Env,
  userId: string,
): Promise<PublicSession[]> {
  return getDb(env.DB)
    .select({
      id: sessions.id,
      createdAt: sessions.createdAt,
      expiresAt: sessions.expiresAt,
      lastSeenAt: sessions.lastSeenAt,
      userAgent: sessions.userAgent,
    })
    .from(sessions)
    .where(eq(sessions.userId, userId))
    .orderBy(desc(sessions.lastSeenAt));
}

export async function revokeUserSession(
  env: Env,
  userId: string,
  sessionId: string,
): Promise<void> {
  await getDb(env.DB)
    .delete(sessions)
    .where(and(eq(sessions.userId, userId), eq(sessions.id, sessionId)));
}

export async function revokeOtherUserSessions(
  env: Env,
  userId: string,
  currentSessionId: string,
): Promise<void> {
  if (!currentSessionId) {
    return;
  }
  await getDb(env.DB)
    .delete(sessions)
    .where(
      and(
        eq(sessions.userId, userId),
        ne(sessions.id, currentSessionId),
      ),
    );
}

export async function updateUserProfile(
  env: Env,
  userId: string,
  patch: { name?: string; theme?: ThemeMode; avatarUrl?: string },
): Promise<void> {
  const updates: Partial<typeof users.$inferInsert> = {
    updatedAt: new Date().toISOString(),
  };
  if (typeof patch.name === "string") {
    updates.name = patch.name.trim().slice(0, 120);
  }
  if (patch.theme === "light" || patch.theme === "dark") {
    updates.theme = patch.theme;
  }
  if (typeof patch.avatarUrl === "string") {
    updates.avatarUrl = patch.avatarUrl.slice(0, 2048);
  }
  await getDb(env.DB).update(users).set(updates).where(eq(users.id, userId));
}

export async function deleteUserAccount(
  env: Env,
  userId: string,
): Promise<void> {
  const db = getDb(env.DB);
  await db.batch([
    db.delete(jobFeedback).where(eq(jobFeedback.userId, userId)),
    db.delete(jobApplications).where(eq(jobApplications.userId, userId)),
    db.delete(candidateProfiles).where(eq(candidateProfiles.userId, userId)),
    db.delete(userJobStates).where(eq(userJobStates.userId, userId)),
    db.delete(userInterests).where(eq(userInterests.userId, userId)),
    db.delete(userRadars).where(eq(userRadars.userId, userId)),
    db.delete(userApiKeys).where(eq(userApiKeys.userId, userId)),
    db.delete(oauthAuthorizationCodes).where(
      eq(oauthAuthorizationCodes.userId, userId),
    ),
    db.delete(oauthAccessTokens).where(eq(oauthAccessTokens.userId, userId)),
    db.delete(sessions).where(eq(sessions.userId, userId)),
    db.delete(oauthAccounts).where(eq(oauthAccounts.userId, userId)),
    db.delete(users).where(eq(users.id, userId)),
  ]);
}

export async function loadUserSyncState(
  env: Env,
  userId: string,
): Promise<UserSyncState> {
  const db = getDb(env.DB);
  const [radarRows, stateRows, userRows] = await db.batch([
    db
      .select()
      .from(userRadars)
      .where(eq(userRadars.userId, userId))
      .orderBy(userRadars.createdAt),
    db
      .select({ jobId: userJobStates.jobId, state: userJobStates.state })
      .from(userJobStates)
      .where(eq(userJobStates.userId, userId))
      .limit(MAX_JOB_STATES),
    db
      .select({ theme: users.theme })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1),
  ]);

  const savedIds: string[] = [];
  const hiddenIds: string[] = [];
  for (const row of stateRows) {
    if (row.state === "saved") {
      savedIds.push(row.jobId);
    } else if (row.state === "hidden") {
      hiddenIds.push(row.jobId);
    }
  }

  return {
    radars: radarRows.map(toRadar),
    savedIds,
    hiddenIds,
    theme: userRows[0]?.theme === "light" ? "light" : "dark",
  };
}

export async function mergeLocalStateIntoUser(
  env: Env,
  userId: string,
  payload: MergeStateInput,
): Promise<void> {
  const db = getDb(env.DB);
  const nowIso = new Date().toISOString();
  const statements: BatchItem<"sqlite">[] = [];

  if (payload.theme === "light" || payload.theme === "dark") {
    statements.push(
      db
        .update(users)
        .set({ theme: payload.theme, updatedAt: nowIso })
        .where(eq(users.id, userId)),
    );
  }

  const radarRows: typeof userRadars.$inferInsert[] = [];
  const seenRadarIds = new Set<string>();
  for (const radar of payload.radars ?? []) {
    if (radarRows.length >= MAX_RADARS) {
      break;
    }
    const id = normalizeRadarId(radar.id);
    if (!id || seenRadarIds.has(id)) {
      continue;
    }
    seenRadarIds.add(id);
    radarRows.push(
      toRadarRow(userId, {
        id,
        name: normalizeRadarName(radar.name),
        filters: radar.filters,
        createdAt: normalizeCreatedAt(radar.createdAt, nowIso),
      }),
    );
  }

  for (const chunkRows of chunk(radarRows, BATCH_STATEMENT_LIMIT)) {
    statements.push(
      db.insert(userRadars).values(chunkRows).onConflictDoNothing(),
    );
  }

  const states = collectJobStates(
    payload.savedIds ?? [],
    payload.hiddenIds ?? [],
  );
  const stateRows = Array.from(states, ([jobId, state]) => ({
    userId,
    jobId,
    state,
    updatedAt: nowIso,
  }));

  for (const chunkRows of chunk(stateRows, BATCH_STATEMENT_LIMIT)) {
    statements.push(
      db
        .insert(userJobStates)
        .values(chunkRows)
        .onConflictDoUpdate({
          target: [userJobStates.userId, userJobStates.jobId],
          set: {
            state: sql`excluded.state`,
            updatedAt: sql`excluded.updated_at`,
          },
        }),
    );
  }

  await runBatches(db, statements);
}

export async function setUserJobState(
  env: Env,
  userId: string,
  jobId: string,
  state: JobState | null,
): Promise<void> {
  const db = getDb(env.DB);
  if (state === null) {
    await db
      .delete(userJobStates)
      .where(
        and(eq(userJobStates.userId, userId), eq(userJobStates.jobId, jobId)),
      );
    return;
  }

  await db
    .insert(userJobStates)
    .values({
      userId,
      jobId,
      state,
      updatedAt: new Date().toISOString(),
    })
    .onConflictDoUpdate({
      target: [userJobStates.userId, userJobStates.jobId],
      set: { state, updatedAt: new Date().toISOString() },
    });
}

export async function clearUserHiddenJobs(
  env: Env,
  userId: string,
): Promise<void> {
  await getDb(env.DB)
    .delete(userJobStates)
    .where(
      and(
        eq(userJobStates.userId, userId),
        eq(userJobStates.state, "hidden"),
      ),
    );
}

export async function upsertUserRadar(
  env: Env,
  userId: string,
  radar: RadarInput,
): Promise<void> {
  const id = normalizeRadarId(radar.id);
  if (!id) {
    return;
  }
  const db = getDb(env.DB);
  const existing = await db
    .select({ id: userRadars.id, userId: userRadars.userId })
    .from(userRadars)
    .where(eq(userRadars.id, id))
    .limit(1);

  if (existing[0] && existing[0].userId !== userId) {
    return;
  }

  if (!existing[0]) {
    const countRows = await db
      .select({ count: sql<number>`count(*)` })
      .from(userRadars)
      .where(eq(userRadars.userId, userId));
    if (Number(countRows[0]?.count ?? 0) >= MAX_RADARS) {
      return;
    }
  }

  const nowIso = new Date().toISOString();
  const row = toRadarRow(userId, {
    id,
    name: normalizeRadarName(radar.name),
    filters: radar.filters,
    createdAt: normalizeCreatedAt(radar.createdAt, nowIso),
  });

  await db
    .insert(userRadars)
    .values(row)
    .onConflictDoUpdate({
      target: userRadars.id,
      setWhere: eq(userRadars.userId, userId),
      set: {
        name: row.name,
        filtersJson: row.filtersJson,
        updatedAt: nowIso,
      },
    });
}

export async function deleteUserRadar(
  env: Env,
  userId: string,
  radarId: string,
): Promise<void> {
  await getDb(env.DB)
    .delete(userRadars)
    .where(and(eq(userRadars.userId, userId), eq(userRadars.id, radarId)));
}

export async function countUserJobStates(
  env: Env,
  userId: string,
): Promise<number> {
  const rows = await getDb(env.DB)
    .select({ count: sql<number>`count(*)` })
    .from(userJobStates)
    .where(eq(userJobStates.userId, userId));
  return Number(rows[0]?.count ?? 0);
}
