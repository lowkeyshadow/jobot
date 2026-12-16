import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "../db/queries";
import {
  jobs,
  userInterests,
  userJobStates,
  userRadars,
  type JobRow,
} from "../db/schema";
import { stripControlCharacters } from "./format";
import { sanitizeFtsQuery } from "./fts";
import { normalizeFilters, type Radar, type RadarFilters } from "./radars";
import {
  EXPERIENCE_LEVELS,
  REGIONS,
  ROLE_CATEGORIES,
  WORK_MODES,
  type ExperienceLevel,
  type Region,
  type RoleCategory,
  type WorkMode,
} from "./validation";

const MAX_ENUM_VALUES = 20;
const MAX_SKILLS = 50;
const MAX_COMPANIES = 50;
const MAX_SKILL_LENGTH = 64;
const MAX_COMPANY_LENGTH = 256;
const RECENT_CANDIDATE_LIMIT = 100;
const FTS_CANDIDATE_LIMIT = 60;
const MAX_RECOMMENDATIONS = 20;
const COMPANY_LOOKUP_CHUNK_SIZE = 80;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const NEW_DISCOVERY_WINDOW_MS = 48 * HOUR_MS;
const NEW_COMPANY_WINDOW_MS = 7 * DAY_MS;

const TOKEN_SPLIT = /[^\p{L}\p{N}_+#.-]+/u;
const SKILL_PATTERN = /^[\p{L}\p{N}_+#.-]{1,64}$/u;

const SCORE_ROLE = 30;
const SCORE_WORK_MODE = 15;
const SCORE_REGION = 15;
const SCORE_EXPERIENCE = 10;
const SCORE_SKILL = 8;
const MAX_SKILL_SCORE = 24;
const SCORE_COMPANY = 20;
const SCORE_RADAR = 12;
const MAX_RADAR_SCORE = 24;
const BONUS_NEW_DISCOVERY = 6;
const BONUS_NEW_COMPANY = 4;
const BONUS_NEW_SINCE_CHECK = 5;

export interface UserInterests {
  roles: RoleCategory[];
  workModes: WorkMode[];
  regions: Region[];
  experienceLevels: ExperienceLevel[];
  skills: string[];
  companies: string[];
  salaryOnly: boolean;
  lastCheckedAt: string | null;
  updatedAt: string;
}

export interface SavedJobEntry {
  job: JobRow;
  savedAt: string;
}

export interface RecommendedJob {
  job: JobRow;
  score: number;
  reasons: string[];
  isNewDiscovery: boolean;
  isNewCompany: boolean;
  isNewSinceCheck: boolean;
}

export type InterestScore = Omit<RecommendedJob, "job">;

export interface ScoreJobOptions {
  radars?: readonly Radar[];
  now?: number;
  companyFirstSeenAt?: string | null;
  lastCheckedAt?: string | null;
}

export function emptyUserInterests(): UserInterests {
  return {
    roles: [],
    workModes: [],
    regions: [],
    experienceLevels: [],
    skills: [],
    companies: [],
    salaryOnly: false,
    lastCheckedAt: null,
    updatedAt: "",
  };
}

export function hasConfiguredInterests(interests: UserInterests): boolean {
  return (
    interests.roles.length > 0 ||
    interests.workModes.length > 0 ||
    interests.regions.length > 0 ||
    interests.experienceLevels.length > 0 ||
    interests.skills.length > 0 ||
    interests.companies.length > 0 ||
    interests.salaryOnly
  );
}

export function normalizeUserInterests(input: unknown): UserInterests {
  const record = isRecord(input) ? input : {};
  return {
    roles: normalizeEnumList<RoleCategory>(
      record.roles,
      ROLE_CATEGORIES,
      MAX_ENUM_VALUES,
    ),
    workModes: normalizeEnumList<WorkMode>(
      record.workModes,
      WORK_MODES,
      MAX_ENUM_VALUES,
    ),
    regions: normalizeEnumList<Region>(
      record.regions,
      REGIONS,
      MAX_ENUM_VALUES,
    ),
    experienceLevels: normalizeEnumList<ExperienceLevel>(
      record.experienceLevels,
      EXPERIENCE_LEVELS,
      MAX_ENUM_VALUES,
    ),
    skills: normalizeSkillList(record.skills),
    companies: normalizeCompanyList(record.companies),
    salaryOnly: record.salaryOnly === true,
    lastCheckedAt: normalizeTimestamp(record.lastCheckedAt),
    updatedAt: normalizeTimestamp(record.updatedAt) ?? "",
  };
}

export async function loadUserInterests(
  env: Env,
  userId: string,
): Promise<UserInterests> {
  const rows = await getDb(env.DB)
    .select()
    .from(userInterests)
    .where(eq(userInterests.userId, userId))
    .limit(1);
  const row = rows[0];
  if (!row) {
    return emptyUserInterests();
  }
  return normalizeUserInterests({
    roles: parseJsonArray(row.rolesJson),
    workModes: parseJsonArray(row.workModesJson),
    regions: parseJsonArray(row.regionsJson),
    experienceLevels: parseJsonArray(row.experienceLevelsJson),
    skills: parseJsonArray(row.skillsJson),
    companies: parseJsonArray(row.companiesJson),
    salaryOnly: row.salaryOnly,
    lastCheckedAt: row.lastCheckedAt,
    updatedAt: row.updatedAt,
  });
}

export async function saveUserInterests(
  env: Env,
  userId: string,
  input: unknown,
): Promise<UserInterests> {
  const db = getDb(env.DB);
  const existingRows = await db
    .select({ lastCheckedAt: userInterests.lastCheckedAt })
    .from(userInterests)
    .where(eq(userInterests.userId, userId))
    .limit(1);

  const normalized = normalizeUserInterests(input);
  const nowIso = new Date().toISOString();
  const lastCheckedAt =
    normalized.lastCheckedAt ?? existingRows[0]?.lastCheckedAt ?? null;
  const saved: UserInterests = { ...normalized, lastCheckedAt, updatedAt: nowIso };

  await db
    .insert(userInterests)
    .values({
      userId,
      rolesJson: JSON.stringify(saved.roles),
      workModesJson: JSON.stringify(saved.workModes),
      regionsJson: JSON.stringify(saved.regions),
      experienceLevelsJson: JSON.stringify(saved.experienceLevels),
      skillsJson: JSON.stringify(saved.skills),
      companiesJson: JSON.stringify(saved.companies),
      salaryOnly: saved.salaryOnly,
      lastCheckedAt: saved.lastCheckedAt,
      updatedAt: nowIso,
    })
    .onConflictDoUpdate({
      target: userInterests.userId,
      set: {
        rolesJson: sql`excluded.roles_json`,
        workModesJson: sql`excluded.work_modes_json`,
        regionsJson: sql`excluded.regions_json`,
        experienceLevelsJson: sql`excluded.experience_levels_json`,
        skillsJson: sql`excluded.skills_json`,
        companiesJson: sql`excluded.companies_json`,
        salaryOnly: sql`excluded.salary_only`,
        lastCheckedAt: sql`excluded.last_checked_at`,
        updatedAt: sql`excluded.updated_at`,
      },
    });

  return saved;
}

export async function markInterestsChecked(
  env: Env,
  userId: string,
): Promise<string> {
  const nowIso = new Date().toISOString();
  await getDb(env.DB)
    .insert(userInterests)
    .values({ userId, lastCheckedAt: nowIso, updatedAt: nowIso })
    .onConflictDoUpdate({
      target: userInterests.userId,
      set: {
        lastCheckedAt: nowIso,
        updatedAt: nowIso,
      },
    });
  return nowIso;
}

export async function loadUserSavedJobs(
  env: Env,
  userId: string,
): Promise<SavedJobEntry[]> {
  const rows = await getDb(env.DB)
    .select({ job: jobs, savedAt: userJobStates.updatedAt })
    .from(userJobStates)
    .innerJoin(jobs, eq(jobs.id, userJobStates.jobId))
    .where(
      and(
        eq(userJobStates.userId, userId),
        eq(userJobStates.state, "saved"),
      ),
    )
    .orderBy(desc(userJobStates.updatedAt));

  return rows.map((row) => ({ job: row.job, savedAt: row.savedAt }));
}

export function scoreJobAgainstInterests(
  job: JobRow,
  interests: UserInterests,
  options: ScoreJobOptions = {},
): InterestScore {
  const nowMs = options.now ?? Date.now();
  const radars = options.radars ?? [];
  const lastCheckedAt = options.lastCheckedAt ?? interests.lastCheckedAt;

  const firstSeenMs = Date.parse(job.firstSeenAt);
  const isNewDiscovery =
    Number.isFinite(firstSeenMs) &&
    nowMs - firstSeenMs >= 0 &&
    nowMs - firstSeenMs <= NEW_DISCOVERY_WINDOW_MS;

  const companyFirstSeenMs = options.companyFirstSeenAt
    ? Date.parse(options.companyFirstSeenAt)
    : Number.NaN;
  const isNewCompany =
    Number.isFinite(companyFirstSeenMs) &&
    nowMs - companyFirstSeenMs >= 0 &&
    nowMs - companyFirstSeenMs <= NEW_COMPANY_WINDOW_MS;

  const lastCheckedMs = lastCheckedAt ? Date.parse(lastCheckedAt) : Number.NaN;
  const isNewSinceCheck =
    Number.isFinite(lastCheckedMs) &&
    Number.isFinite(firstSeenMs) &&
    firstSeenMs > lastCheckedMs;

  const base: InterestScore = {
    score: 0,
    reasons: [],
    isNewDiscovery,
    isNewCompany,
    isNewSinceCheck,
  };

  if (!hasConfiguredInterests(interests)) {
    return base;
  }
  if (interests.salaryOnly && !hasSalary(job)) {
    return base;
  }

  const reasons: string[] = [];
  let score = 0;

  if (interests.roles.includes(job.roleCategory as RoleCategory)) {
    score += SCORE_ROLE;
    reasons.push("role");
  }
  if (interests.workModes.includes(job.workMode as WorkMode)) {
    score += SCORE_WORK_MODE;
    reasons.push("work_mode");
  }
  if (interests.regions.includes(job.region as Region)) {
    score += SCORE_REGION;
    reasons.push("region");
  }
  if (
    interests.experienceLevels.includes(job.experienceLevel as ExperienceLevel)
  ) {
    score += SCORE_EXPERIENCE;
    reasons.push("experience");
  }

  const tags = parseTags(job.tagsJson);
  const tokens = textTokens(
    job.title,
    job.tagsText,
    job.descriptionSnippet,
    ...tags,
  );
  let skillMatches = 0;
  for (const skill of interests.skills) {
    if (tags.includes(skill) || tokens.has(skill)) {
      skillMatches += 1;
    }
  }
  if (skillMatches > 0) {
    score += Math.min(skillMatches * SCORE_SKILL, MAX_SKILL_SCORE);
    reasons.push("skills");
  }

  const companyKey = job.company.toLowerCase();
  const slugKey = job.companySlug.toLowerCase();
  if (
    (companyKey && interests.companies.includes(companyKey)) ||
    (slugKey && interests.companies.includes(slugKey))
  ) {
    score += SCORE_COMPANY;
    reasons.push("company");
  }

  let radarMatches = 0;
  for (const radar of radars) {
    if (jobMatchesRadarFilters(job, radar.filters, nowMs, tags, tokens)) {
      radarMatches += 1;
      reasons.push(`radar:${radar.name}`);
    }
  }
  if (radarMatches > 0) {
    score += Math.min(radarMatches * SCORE_RADAR, MAX_RADAR_SCORE);
  }

  if (score === 0) {
    return base;
  }

  if (isNewDiscovery) {
    score += BONUS_NEW_DISCOVERY;
    reasons.push("new_discovery");
  }
  if (isNewCompany) {
    score += BONUS_NEW_COMPANY;
    reasons.push("new_company");
  }
  if (isNewSinceCheck) {
    score += BONUS_NEW_SINCE_CHECK;
    reasons.push("new_since_check");
  }

  return {
    score,
    reasons,
    isNewDiscovery,
    isNewCompany,
    isNewSinceCheck,
  };
}

export async function findRecommendedJobsForUser(
  env: Env,
  userId: string,
): Promise<RecommendedJob[]> {
  const db = getDb(env.DB);
  const nowMs = Date.now();
  const interests = await loadUserInterests(env, userId);
  if (!hasConfiguredInterests(interests)) {
    return [];
  }

  const ftsQuery = buildOrFtsQuery(interests.skills);

  const [recentRows, ftsRows, hiddenRows, radarRows] = await Promise.all([
    db
      .select()
      .from(jobs)
      .where(eq(jobs.isActive, true))
      .orderBy(desc(jobs.firstSeenAt))
      .limit(RECENT_CANDIDATE_LIMIT),
    ftsQuery
      ? db
          .select()
          .from(jobs)
          .where(
            and(
              eq(jobs.isActive, true),
              sql`jobs.rowid IN (SELECT rowid FROM jobs_fts WHERE jobs_fts MATCH ${ftsQuery})`,
            ),
          )
          .orderBy(desc(jobs.firstSeenAt))
          .limit(FTS_CANDIDATE_LIMIT)
      : Promise.resolve([] as JobRow[]),
    db
      .select({ jobId: userJobStates.jobId })
      .from(userJobStates)
      .where(
        and(
          eq(userJobStates.userId, userId),
          eq(userJobStates.state, "hidden"),
        ),
      ),
    db.select().from(userRadars).where(eq(userRadars.userId, userId)),
  ]);

  const hiddenIds = new Set(hiddenRows.map((row) => row.jobId));
  const candidates = new Map<string, JobRow>();
  for (const row of recentRows) {
    candidates.set(row.id, row);
  }
  for (const row of ftsRows) {
    candidates.set(row.id, row);
  }
  for (const id of hiddenIds) {
    candidates.delete(id);
  }
  if (candidates.size === 0) {
    return [];
  }

  const radars: Radar[] = radarRows.map((row) => ({
    id: row.id,
    name: row.name,
    filters: parseRadarFilters(row.filtersJson),
    builtin: false,
    createdAt: row.createdAt,
  }));

  const companyKeys = new Set<string>(interests.companies);
  for (const job of candidates.values()) {
    const key = job.company.toLowerCase();
    if (key) {
      companyKeys.add(key);
    }
  }

  const companyFirstSeen = new Map<string, string>();
  const companyKeyList = [...companyKeys];
  if (companyKeyList.length > 0) {
    const chunks: string[][] = [];
    for (
      let index = 0;
      index < companyKeyList.length;
      index += COMPANY_LOOKUP_CHUNK_SIZE
    ) {
      chunks.push(
        companyKeyList.slice(index, index + COMPANY_LOOKUP_CHUNK_SIZE),
      );
    }

    const chunkRows = await Promise.all(
      chunks.map((chunkKeys) =>
        db
          .select({
            company: sql<string>`lower(${jobs.company})`,
            firstSeenAt: sql<string>`min(${jobs.firstSeenAt})`,
          })
          .from(jobs)
          .where(inArray(sql<string>`lower(${jobs.company})`, chunkKeys))
          .groupBy(sql`lower(${jobs.company})`),
      ),
    );

    for (const companyRows of chunkRows) {
      for (const row of companyRows) {
        const existing = companyFirstSeen.get(row.company);
        if (!existing || row.firstSeenAt < existing) {
          companyFirstSeen.set(row.company, row.firstSeenAt);
        }
      }
    }
  }

  const recommended: RecommendedJob[] = [];
  for (const job of candidates.values()) {
    const score = scoreJobAgainstInterests(job, interests, {
      radars,
      now: nowMs,
      companyFirstSeenAt: companyFirstSeen.get(job.company.toLowerCase()) ?? null,
      lastCheckedAt: interests.lastCheckedAt,
    });
    if (score.score <= 0) {
      continue;
    }
    recommended.push({ job, ...score });
  }

  recommended.sort((a, b) => {
    if (a.isNewSinceCheck !== b.isNewSinceCheck) {
      return a.isNewSinceCheck ? -1 : 1;
    }
    if (a.score !== b.score) {
      return b.score - a.score;
    }
    if (a.job.firstSeenAt !== b.job.firstSeenAt) {
      return a.job.firstSeenAt < b.job.firstSeenAt ? 1 : -1;
    }
    if (a.job.postedAt !== b.job.postedAt) {
      return a.job.postedAt < b.job.postedAt ? 1 : -1;
    }
    return 0;
  });

  return recommended.slice(0, MAX_RECOMMENDATIONS);
}

function jobMatchesRadarFilters(
  job: JobRow,
  filters: RadarFilters,
  nowMs: number,
  tags: readonly string[],
  tokens: ReadonlySet<string>,
): boolean {
  if (filters.mode && job.workMode !== filters.mode) {
    return false;
  }
  if (filters.role && job.roleCategory !== filters.role) {
    return false;
  }
  if (filters.region && job.region !== filters.region) {
    return false;
  }
  if (filters.exp) {
    if (filters.exp === "beginner") {
      if (
        !["internship", "entry"].includes(job.experienceLevel)
      ) {
        return false;
      }
    } else if (job.experienceLevel !== filters.exp) {
      return false;
    }
  }
  if (filters.salaryOnly && !hasSalary(job)) {
    return false;
  }
  if (filters.days) {
    const postedMs = Date.parse(job.postedAt);
    if (
      !Number.isFinite(postedMs) ||
      nowMs - postedMs > filters.days * DAY_MS
    ) {
      return false;
    }
  }
  if (filters.q) {
    const queryTokens = textTokens(filters.q);
    for (const token of queryTokens) {
      if (!tokens.has(token)) {
        return false;
      }
    }
  }
  for (const tag of filters.tags) {
    if (!tags.includes(tag) && !tokens.has(tag)) {
      return false;
    }
  }
  return true;
}

function buildOrFtsQuery(skills: readonly string[]): string {
  const sanitized = sanitizeFtsQuery(skills.join(" "));
  if (!sanitized) {
    return "";
  }
  return sanitized.replace(/ AND /g, " OR ");
}

function parseRadarFilters(value: string): RadarFilters {
  try {
    return normalizeFilters(JSON.parse(value));
  } catch {
    return normalizeFilters(null);
  }
}

function hasSalary(job: JobRow): boolean {
  return job.salaryMin != null || job.salaryMax != null;
}

function parseTags(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .filter((entry): entry is string => typeof entry === "string")
      .map((entry) => entry.toLowerCase());
  } catch {
    return [];
  }
}

function parseJsonArray(value: string): unknown[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function textTokens(...values: readonly string[]): Set<string> {
  const tokens = new Set<string>();
  for (const value of values) {
    for (const token of value.toLowerCase().split(TOKEN_SPLIT)) {
      if (token.length > 0) {
        tokens.add(token);
      }
    }
  }
  return tokens;
}

function normalizeEnumList<T extends string>(
  value: unknown,
  allowed: readonly T[],
  max: number,
): T[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const result: T[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") {
      continue;
    }
    const normalized = entry.trim().toLowerCase();
    if (
      (allowed as readonly string[]).includes(normalized) &&
      !result.includes(normalized as T)
    ) {
      result.push(normalized as T);
    }
    if (result.length >= max) {
      break;
    }
  }
  return result;
}

function normalizeSkillList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") {
      continue;
    }
    const skill = stripControlCharacters(entry).trim().toLowerCase();
    if (
      skill.length <= MAX_SKILL_LENGTH &&
      SKILL_PATTERN.test(skill) &&
      !result.includes(skill)
    ) {
      result.push(skill);
    }
    if (result.length >= MAX_SKILLS) {
      break;
    }
  }
  return result;
}

function normalizeCompanyList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") {
      continue;
    }
    const company = stripControlCharacters(entry)
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase()
      .slice(0, MAX_COMPANY_LENGTH);
    if (company.length > 0 && !result.includes(company)) {
      result.push(company);
    }
    if (result.length >= MAX_COMPANIES) {
      break;
    }
  }
  return result;
}

function normalizeTimestamp(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed || Number.isNaN(Date.parse(trimmed))) {
    return null;
  }
  return trimmed.slice(0, 64);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
