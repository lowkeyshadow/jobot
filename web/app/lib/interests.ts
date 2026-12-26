import { and, desc, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import { getDb } from "../db/queries";
import {
  jobs,
  userInterests,
  userJobStates,
  userRadars,
  type JobRow,
} from "../db/schema";
import { stripControlCharacters } from "./format";
import { sanitizeFtsQuery, sanitizeTagFtsQuery } from "./fts";
import { normalizeFilters, type Radar, type RadarFilters } from "./radars";
import {
  isSeniorJobTitle,
  profileFromInterests,
  scoreJobForCandidate,
  type CandidateProfile,
  type EligibilityStatus,
  type SkillLevel,
  type SkillScoreBreakdown,
} from "./matching";
import { normalizeSkill } from "./skillGraph";
import { listCandidateProfiles } from "./profiles";
import {
  loadFeedbackAdjustments,
  type FeedbackProfileAdjustments,
} from "./feedback";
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
const MAX_RECOMMENDATIONS = 20;
const MAX_COMPANY_FILTER = 20;
const MAX_SAMPLE_JOBS = 3;
const COMPANY_LOOKUP_CHUNK_SIZE = 80;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const NEW_DISCOVERY_WINDOW_MS = 48 * HOUR_MS;
const NEW_COMPANY_WINDOW_MS = 7 * DAY_MS;

const TOKEN_SPLIT = /[^\p{L}\p{N}_+#.-]+/u;
const SKILL_PATTERN = /^[\p{L}\p{N}_+#.-]{1,64}$/u;

const WORK_MODE_TOKEN_ALIASES: Record<string, WorkMode> = {
  remote: "remote",
  hybrid: "hybrid",
  onsite: "onsite",
  "on-site": "onsite",
  wfh: "remote",
  "work-from-home": "remote",
};

const EXPERIENCE_TOKENS = new Set([
  "internship",
  "intern",
  "fresher",
  "entry",
  "entry-level",
  "junior",
  "senior",
]);

const REGION_TOKENS = new Set([
  "india",
  "global",
  "us",
  "usa",
  "eu",
  "apac",
  "latam",
]);

export function isWorkModeToken(token: string): token is WorkMode {
  return token in WORK_MODE_TOKEN_ALIASES;
}

export function isNonSkillToken(token: string): boolean {
  return (
    token in WORK_MODE_TOKEN_ALIASES ||
    EXPERIENCE_TOKENS.has(token) ||
    REGION_TOKENS.has(token)
  );
}

function extractWorkModesFromTokens(tokens: readonly string[]): WorkMode[] {
  const result: WorkMode[] = [];
  for (const token of tokens) {
    const mode = WORK_MODE_TOKEN_ALIASES[token];
    if (mode && !result.includes(mode)) {
      result.push(mode);
    }
  }
  return result;
}

export function extractWorkModesFromSkills(value: unknown): WorkMode[] {
  return extractWorkModesFromTokens(cleanSkillTokens(value));
}

function cleanSkillTokens(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") {
      continue;
    }
    const token = stripControlCharacters(entry).trim().toLowerCase();
    if (
      token.length > 0 &&
      token.length <= MAX_SKILL_LENGTH &&
      SKILL_PATTERN.test(token) &&
      !result.includes(token)
    ) {
      result.push(token);
    }
    if (result.length >= MAX_SKILLS) {
      break;
    }
  }
  return result;
}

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
  learningSkills: string[];
  skillProficiencies: Record<string, SkillLevel>;
  excludedSkills: string[];
  companies: string[];
  salaryOnly: boolean;
  lastCheckedAt: string | null;
  updatedAt: string;
}

export interface SavedJobsOptions {
  includeDescriptionHtml?: boolean;
}

export interface RecommendationOptions {
  includeDescriptionHtml?: boolean;
  interests?: UserInterests;
  radars?: readonly Radar[];
  profile?: CandidateProfile;
  feedbackAdjustments?: FeedbackProfileAdjustments | null;
}

export interface SavedJobEntry {
  job: JobRow;
  savedAt: string;
}

export interface RecommendedJob {
  job: JobRow;
  score: number;
  rankingScore?: number;
  reasons: string[];
  isNewDiscovery: boolean;
  isNewCompany: boolean;
  isNewSinceCheck: boolean;
  eligibilityStatus?: EligibilityStatus;
  geoEligibility?: "eligible" | "ineligible" | "uncertain";
  eligibilityReason?: string;
  skillsMatch?: number;
  experienceMatch?: number;
  locationMatch?: number;
  missingRequirements?: string[];
  learningAlignedSkills?: string[];
  scoreBreakdown?: SkillScoreBreakdown;
  components?: {
    roleScore: number;
    skillsScore: number;
    experienceScore: number;
    locationScore: number;
    workModeScore: number;
    freshnessScore: number;
    penalties: number;
    finalScore: number;
  };
}

export type InterestScore = Omit<RecommendedJob, "job">;

export interface ScoreJobOptions {
  radars?: readonly Radar[];
  now?: number;
  companyFirstSeenAt?: string | null;
  lastCheckedAt?: string | null;
}

export interface RecommendedCompany {
  company: string;
  companySlug: string;
  matchCount: number;
  topScore: number;
  isNewCompany: boolean;
  isWatched: boolean;
  latestFirstSeenAt: string;
  latestPostedAt: string;
  workModes: WorkMode[];
  regions: Region[];
  roles: RoleCategory[];
  reasons: string[];
  sampleJobs: RecommendedJob[];
}

export interface InterestRecommendations {
  jobs: RecommendedJob[];
  companies: RecommendedCompany[];
}

export function emptyUserInterests(): UserInterests {
  return {
    roles: [],
    workModes: [],
    regions: [],
    experienceLevels: [],
    skills: [],
    learningSkills: [],
    skillProficiencies: {},
    excludedSkills: [],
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
    interests.learningSkills.length > 0 ||
    interests.excludedSkills.length > 0 ||
    interests.companies.length > 0 ||
    interests.salaryOnly
  );
}

const VALID_SKILL_LEVELS = new Set<SkillLevel>([
  "beginner",
  "familiar",
  "intermediate",
  "advanced",
]);

function normalizeSkillProficiencies(
  value: unknown,
): Record<string, SkillLevel> {
  if (!isRecord(value)) {
    return {};
  }
  const result: Record<string, SkillLevel> = {};
  for (const [key, rawLevel] of Object.entries(value)) {
    if (typeof rawLevel !== "string") {
      continue;
    }
    const level = rawLevel.trim().toLowerCase() as SkillLevel;
    if (!VALID_SKILL_LEVELS.has(level)) {
      continue;
    }
    const normalizedKey = normalizeSkill(key) || key.trim().toLowerCase();
    if (normalizedKey && !isNonSkillToken(normalizedKey)) {
      result[normalizedKey] = level;
    }
  }
  return result;
}

export function normalizeUserInterests(input: unknown): UserInterests {
  const record = isRecord(input) ? input : {};
  const skillTokens = cleanSkillTokens(record.skills);
  const workModeTokens = extractWorkModesFromTokens(skillTokens);
  const skills = skillTokens.filter((token) => !isNonSkillToken(token));
  const learningSkills = cleanSkillTokens(record.learningSkills).filter(
    (token) => !isNonSkillToken(token),
  );
  const explicitWorkModes = normalizeEnumList<WorkMode>(
    record.workModes,
    WORK_MODES,
    MAX_ENUM_VALUES,
  );
  const mergedWorkModes = [...explicitWorkModes];
  for (const mode of workModeTokens) {
    if (!mergedWorkModes.includes(mode)) {
      mergedWorkModes.push(mode);
    }
  }
  return {
    roles: normalizeEnumList<RoleCategory>(
      record.roles,
      ROLE_CATEGORIES,
      MAX_ENUM_VALUES,
    ),
    workModes: mergedWorkModes,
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
    skills: skills.slice(0, MAX_SKILLS),
    learningSkills: learningSkills.slice(0, MAX_SKILLS),
    skillProficiencies: normalizeSkillProficiencies(record.skillProficiencies),
    excludedSkills: normalizeSkillList(record.excludedSkills).filter(
      (token) => !isNonSkillToken(token),
    ),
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
    learningSkills: parseJsonArray(row.learningSkillsJson),
    skillProficiencies: parseJsonRecord(row.skillProficienciesJson),
    excludedSkills: parseJsonArray(row.excludedSkillsJson),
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
      learningSkillsJson: JSON.stringify(saved.learningSkills),
      skillProficienciesJson: JSON.stringify(saved.skillProficiencies),
      excludedSkillsJson: JSON.stringify(saved.excludedSkills),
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
        learningSkillsJson: sql`excluded.learning_skills_json`,
        skillProficienciesJson: sql`excluded.skill_proficiencies_json`,
        excludedSkillsJson: sql`excluded.excluded_skills_json`,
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

type SlimJobRow = Omit<JobRow, "descriptionHtml">;

function slimJobColumns() {
  return {
    id: jobs.id,
    contentHash: jobs.contentHash,
    source: jobs.source,
    externalId: jobs.externalId,
    company: jobs.company,
    companySlug: jobs.companySlug,
    title: jobs.title,
    location: jobs.location,
    workMode: jobs.workMode,
    region: jobs.region,
    roleCategory: jobs.roleCategory,
    experienceLevel: jobs.experienceLevel,
    tagsJson: jobs.tagsJson,
    tagsText: jobs.tagsText,
    salaryMin: jobs.salaryMin,
    salaryMax: jobs.salaryMax,
    salaryCurrency: jobs.salaryCurrency,
    applyUrl: jobs.applyUrl,
    sourceUrl: jobs.sourceUrl,
    descriptionSnippet: jobs.descriptionSnippet,
    descriptionKey: jobs.descriptionKey,
    postedAt: jobs.postedAt,
    firstSeenAt: jobs.firstSeenAt,
    lastSeenAt: jobs.lastSeenAt,
    isActive: jobs.isActive,
    canonicalKey: jobs.canonicalKey,
    yearsMin: jobs.yearsMin,
    yearsMax: jobs.yearsMax,
    qualityScore: jobs.qualityScore,
    intelligenceJson: jobs.intelligenceJson,
    geoScope: jobs.geoScope,
    salaryUsdMax: jobs.salaryUsdMax,
  };
}

function withEmptyDescriptionHtml(row: SlimJobRow): JobRow {
  return { ...row, descriptionHtml: "" };
}

export async function loadUserSavedJobs(
  env: Env,
  userId: string,
  options: SavedJobsOptions = {},
): Promise<SavedJobEntry[]> {
  const includeDescriptionHtml = options.includeDescriptionHtml ?? true;
  const db = getDb(env.DB);
  const where = and(
    eq(userJobStates.userId, userId),
    eq(userJobStates.state, "saved"),
  );

  if (includeDescriptionHtml) {
    const rows = await db
      .select({ job: jobs, savedAt: userJobStates.updatedAt })
      .from(userJobStates)
      .innerJoin(jobs, eq(jobs.id, userJobStates.jobId))
      .where(where)
      .orderBy(desc(userJobStates.updatedAt));

    return rows.map((row) => ({ job: row.job, savedAt: row.savedAt }));
  }

  const rows = await db
    .select({ job: slimJobColumns(), savedAt: userJobStates.updatedAt })
    .from(userJobStates)
    .innerJoin(jobs, eq(jobs.id, userJobStates.jobId))
    .where(where)
    .orderBy(desc(userJobStates.updatedAt));

  return rows.map((row) => ({
    job: withEmptyDescriptionHtml(row.job),
    savedAt: row.savedAt,
  }));
}

export function buildOrFtsQuery(skills: readonly string[]): string {
  const seen = new Set<string>();
  const clauses: string[] = [];
  for (const skill of skills) {
    const sanitized = sanitizeFtsQuery(skill);
    if (!sanitized || seen.has(sanitized)) {
      continue;
    }
    seen.add(sanitized);
    const tokenCount = sanitized.split(" AND ").length;
    clauses.push(tokenCount > 1 ? `(${sanitized})` : sanitized);
  }
  if (clauses.length > 25) {
    return clauses.slice(0, 25).join(" OR ");
  }
  return clauses.join(" OR ");
}

export interface InterestFilterConditionOptions {
  maxCompanies?: number;
}

export function buildInterestFilterConditions(
  interests: UserInterests,
  options: InterestFilterConditionOptions = {},
): SQL[] {
  const conditions: SQL[] = [];

  if (interests.roles.length > 0) {
    conditions.push(inArray(jobs.roleCategory, interests.roles));
  }
  if (interests.workModes.length > 0) {
    conditions.push(inArray(jobs.workMode, interests.workModes));
  }
  if (interests.regions.length > 0) {
    conditions.push(inArray(jobs.region, interests.regions));
  }
  if (interests.experienceLevels.length > 0) {
    conditions.push(
      inArray(jobs.experienceLevel, interests.experienceLevels),
    );
  }
  if (interests.salaryOnly) {
    conditions.push(
      sql`(jobs.salary_min IS NOT NULL OR jobs.salary_max IS NOT NULL)`,
    );
  }
  if (interests.skills.length > 0) {
    const ftsQuery = buildOrFtsQuery(interests.skills);
    if (ftsQuery) {
      conditions.push(
        sql`jobs.rowid IN (SELECT rowid FROM jobs_fts WHERE jobs_fts MATCH ${ftsQuery})`,
      );
    }
  }
  if (interests.excludedSkills.length > 0) {
    const excludeQuery = sanitizeTagFtsQuery(interests.excludedSkills, "any");
    if (excludeQuery) {
      conditions.push(
        sql`jobs.rowid NOT IN (SELECT rowid FROM jobs_fts WHERE jobs_fts MATCH ${excludeQuery})`,
      );
    }
  }
  if (interests.companies.length > 0) {
    const cap = Math.max(
      0,
      Math.min(MAX_COMPANY_FILTER, options.maxCompanies ?? MAX_COMPANY_FILTER),
    );
    const keys = Array.from(
      new Set(
        interests.companies
          .map((company) => company.trim().toLowerCase())
          .filter(Boolean),
      ),
    ).slice(0, cap);
    if (keys.length > 0) {
      const companyCondition = or(
        inArray(sql`lower(${jobs.company})`, keys),
        inArray(sql`lower(${jobs.companySlug})`, keys),
      );
      if (companyCondition) {
        conditions.push(companyCondition);
      }
    }
  }

  return conditions;
}

export function buildInterestSummary(interests: UserInterests): string {
  const parts: string[] = [];
  if (interests.roles.length > 0) {
    parts.push(`roles: ${interests.roles.join(", ")}`);
  }
  if (interests.workModes.length > 0) {
    parts.push(`modes: ${interests.workModes.join(", ")}`);
  }
  if (interests.regions.length > 0) {
    parts.push(`regions: ${interests.regions.join(", ")}`);
  }
  if (interests.experienceLevels.length > 0) {
    parts.push(`exp: ${interests.experienceLevels.join(", ")}`);
  }
  if (interests.skills.length > 0) {
    parts.push(`skills: ${interests.skills.join(", ")}`);
  }
  if (interests.companies.length > 0) {
    parts.push(`companies: ${interests.companies.join(", ")}`);
  }
  if (interests.excludedSkills.length > 0) {
    parts.push(`without: ${interests.excludedSkills.join(", ")}`);
  }
  if (interests.salaryOnly) {
    parts.push("salary only");
  }
  return parts.join(" · ");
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

  const tags = parseTags(job.tagsJson);
  const tokens = textTokens(
    job.title,
    job.tagsText,
    job.descriptionSnippet,
    ...tags,
  );

  if (!interestDimensionsMatch(job, interests, tags, tokens)) {
    return base;
  }

  const reasons: string[] = [];
  let score = 0;

  if (
    interests.roles.length > 0 &&
    interests.roles.includes(job.roleCategory as RoleCategory)
  ) {
    score += SCORE_ROLE;
    reasons.push("role");
  }
  if (
    interests.workModes.length > 0 &&
    interests.workModes.includes(job.workMode as WorkMode)
  ) {
    score += SCORE_WORK_MODE;
    reasons.push("work_mode");
  }
  if (
    interests.regions.length > 0 &&
    interests.regions.includes(job.region as Region)
  ) {
    score += SCORE_REGION;
    reasons.push("region");
  }
  if (
    interests.experienceLevels.length > 0 &&
    interests.experienceLevels.includes(
      job.experienceLevel as ExperienceLevel,
    )
  ) {
    score += SCORE_EXPERIENCE;
    reasons.push("experience");
  }

  const skillList = interests.skills.filter((skill) => !isNonSkillToken(skill));
  let skillMatches = 0;
  for (const skill of skillList) {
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

function interestDimensionsMatch(
  job: JobRow,
  interests: UserInterests,
  tags: readonly string[],
  tokens: ReadonlySet<string>,
): boolean {
  if (
    interests.roles.length > 0 &&
    !interests.roles.includes(job.roleCategory as RoleCategory)
  ) {
    return false;
  }
  if (
    interests.workModes.length > 0 &&
    !interests.workModes.includes(job.workMode as WorkMode)
  ) {
    return false;
  }
  if (
    interests.regions.length > 0 &&
    !interests.regions.includes(job.region as Region)
  ) {
    return false;
  }
  if (
    interests.experienceLevels.length > 0 &&
    !interests.experienceLevels.includes(
      job.experienceLevel as ExperienceLevel,
    )
  ) {
    return false;
  }
  if (interests.salaryOnly && !hasSalary(job)) {
    return false;
  }
  const skillList = interests.skills.filter((skill) => !isNonSkillToken(skill));
  if (skillList.length > 0) {
    let skillMatches = 0;
    for (const skill of skillList) {
      if (tags.includes(skill) || tokens.has(skill)) {
        skillMatches += 1;
      }
    }
    if (skillMatches === 0) {
      return false;
    }
  }
  if (interests.companies.length > 0) {
    const companyKey = job.company.toLowerCase();
    const slugKey = job.companySlug.toLowerCase();
    const matched =
      (companyKey.length > 0 && interests.companies.includes(companyKey)) ||
      (slugKey.length > 0 && interests.companies.includes(slugKey));
    if (!matched) {
      return false;
    }
  }
  if (
    interests.excludedSkills.length > 0 &&
    interests.excludedSkills.some((skill) => tags.includes(skill))
  ) {
    return false;
  }
  return true;
}

function compareRecommendedJobs(
  a: RecommendedJob,
  b: RecommendedJob,
): number {
  const aUncertain =
    a.eligibilityStatus === "uncertain" || a.geoEligibility === "uncertain";
  const bUncertain =
    b.eligibilityStatus === "uncertain" || b.geoEligibility === "uncertain";
  if (aUncertain !== bUncertain) {
    return aUncertain ? 1 : -1;
  }
  if (a.isNewSinceCheck !== b.isNewSinceCheck) {
    return a.isNewSinceCheck ? -1 : 1;
  }
  const aRank = a.rankingScore ?? a.score;
  const bRank = b.rankingScore ?? b.score;
  if (aRank !== bRank) {
    return bRank - aRank;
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
}

export async function findInterestRecommendationsForUser(
  env: Env,
  userId: string,
  options: RecommendationOptions = {},
): Promise<InterestRecommendations> {
  const db = getDb(env.DB);
  const nowMs = Date.now();
  const includeDescriptionHtml = options.includeDescriptionHtml ?? true;

  // Normalize interests first so work-mode tokens in skills migrate to
  // workModes and never filter jobs via FTS.
  const interests = options.interests
    ? normalizeUserInterests(options.interests)
    : await loadUserInterests(env, userId);
  if (!hasConfiguredInterests(interests)) {
    return { jobs: [], companies: [] };
  }

  const profilePromise: Promise<CandidateProfile> = options.profile
    ? Promise.resolve(options.profile)
    : listCandidateProfiles(env, userId).then((profiles) => {
        const stored =
          profiles.find((entry) => entry.isDefault) ?? profiles[0] ?? null;
        if (!stored) {
          return profileFromInterests(interests);
        }
        return {
          ...stored,
          roles: stored.roles.length > 0 ? stored.roles : interests.roles,
          workModes:
            stored.workModes.length > 0 ? stored.workModes : interests.workModes,
          regions:
            stored.regions.length > 0 ? stored.regions : interests.regions,
          experienceLevels:
            stored.experienceLevels.length > 0
              ? stored.experienceLevels
              : interests.experienceLevels,
          skills:
            stored.skills.length > 0
              ? stored.skills
              : interests.skills.map((name) => {
                  const normalized = normalizeSkill(name);
                  const level =
                    interests.skillProficiencies?.[normalized] ??
                    interests.skillProficiencies?.[name.toLowerCase()] ??
                    "intermediate";
                  return {
                    name,
                    level,
                  };
                }),
          learningSkills:
            stored.learningSkills.length > 0
              ? stored.learningSkills
              : interests.learningSkills,
          excludedSkills:
            stored.excludedSkills.length > 0
              ? stored.excludedSkills
              : interests.excludedSkills,
          companies:
            stored.companies.length > 0 ? stored.companies : interests.companies,
          salaryOnly: stored.salaryOnly || interests.salaryOnly,
        };
      });

  const feedbackPromise: Promise<FeedbackProfileAdjustments | null> =
    options.feedbackAdjustments !== undefined
      ? Promise.resolve(options.feedbackAdjustments)
      : loadFeedbackAdjustments(env, userId);

  const [profile, feedbackAdjustments] = await Promise.all([
    profilePromise,
    feedbackPromise,
  ]);

  const effectiveExpLevels =
    interests.experienceLevels.length > 0
      ? interests.experienceLevels
      : profile.experienceLevels;
  const targetsEntryOnly =
    effectiveExpLevels.length > 0 &&
    effectiveExpLevels.every(
      (level) =>
        level === "internship" || level === "fresher" || level === "entry",
    );

  const hardConditions: SQL[] = [
    eq(jobs.isActive, true),
    sql`NOT EXISTS (SELECT 1 FROM user_job_states WHERE user_id = ${userId} AND job_id = jobs.id AND state = 'hidden')`,
  ];
  if (interests.salaryOnly) {
    hardConditions.push(
      sql`(jobs.salary_min IS NOT NULL OR jobs.salary_max IS NOT NULL)`,
    );
  }
  if (interests.excludedSkills.length > 0) {
    const excludeQuery = sanitizeTagFtsQuery(interests.excludedSkills, "any");
    if (excludeQuery) {
      hardConditions.push(
        sql`jobs.rowid NOT IN (SELECT rowid FROM jobs_fts WHERE jobs_fts MATCH ${excludeQuery})`,
      );
    }
  }
  if (targetsEntryOnly) {
    hardConditions.push(
      sql`jobs.experience_level != 'senior' AND (jobs.years_min IS NULL OR jobs.years_min < 5)`,
    );
  }

  const recentWhere = and(...hardConditions);
  const fetchJobsPool = (whereClause: SQL | undefined, limit: number): Promise<JobRow[]> =>
    includeDescriptionHtml
      ? db
          .select()
          .from(jobs)
          .where(whereClause)
          .orderBy(desc(jobs.qualityScore), desc(jobs.postedAt))
          .limit(limit)
      : db
          .select(slimJobColumns())
          .from(jobs)
          .where(whereClause)
          .orderBy(desc(jobs.qualityScore), desc(jobs.postedAt))
          .limit(limit)
          .then((slimRows) => slimRows.map(withEmptyDescriptionHtml));

  const skillFtsQuery =
    interests.skills.length > 0 ? buildOrFtsQuery(interests.skills) : "";
  const skillWhere = skillFtsQuery
    ? and(
        ...hardConditions,
        sql`jobs.rowid IN (SELECT rowid FROM jobs_fts WHERE jobs_fts MATCH ${skillFtsQuery})`,
      )
    : null;

  const recentRowsPromise = fetchJobsPool(recentWhere, 300);
  const skillRowsPromise = skillWhere
    ? fetchJobsPool(skillWhere, 200)
    : Promise.resolve<JobRow[]>([]);

  const radarsPromise: Promise<readonly Radar[]> = options.radars
    ? Promise.resolve(options.radars)
    : db
        .select()
        .from(userRadars)
        .where(eq(userRadars.userId, userId))
        .then((radarRows) =>
          radarRows.map((row) => ({
            id: row.id,
            name: row.name,
            filters: parseRadarFilters(row.filtersJson),
            builtin: false,
            createdAt: row.createdAt,
          })),
        );

  const [recentRows, skillRows, radars] = await Promise.all([
    recentRowsPromise,
    skillRowsPromise,
    radarsPromise,
  ]);

  const mergedById = new Map<string, JobRow>();
  for (const row of skillRows) {
    mergedById.set(row.id, row);
  }
  for (const row of recentRows) {
    if (!mergedById.has(row.id)) {
      mergedById.set(row.id, row);
    }
    if (mergedById.size >= 400) {
      break;
    }
  }
  const rows = Array.from(mergedById.values()).slice(0, 400);

  const seenKeys = new Set<string>();
  const seenCrossSource = new Map<string, { source: string; applyUrl: string }>();
  const uniqueRows: JobRow[] = [];
  for (const row of rows) {
    const canonical = (row.canonicalKey ?? "").trim();
    if (canonical) {
      const key = `canonical:${canonical.toLowerCase()}`;
      if (seenKeys.has(key)) {
        continue;
      }
      seenKeys.add(key);
      uniqueRows.push(row);
      continue;
    }
    const fallbackTitle = row.title
      .toLowerCase()
      .replace(/\s*\([^)]*\)\s*/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const fallbackKey = `${row.company.toLowerCase()}|${fallbackTitle}|${row.workMode}`;
    const prev = seenCrossSource.get(fallbackKey);
    if (prev && (prev.source !== row.source || prev.applyUrl === row.applyUrl)) {
      continue;
    }
    if (!prev) {
      seenCrossSource.set(fallbackKey, {
        source: row.source,
        applyUrl: row.applyUrl,
      });
    }
    uniqueRows.push(row);
  }

  const companyKeys = new Set<string>();
  for (const row of uniqueRows) {
    const firstSeenMs = Date.parse(row.firstSeenAt);
    if (
      !Number.isFinite(firstSeenMs) ||
      nowMs - firstSeenMs < 0 ||
      nowMs - firstSeenMs > NEW_COMPANY_WINDOW_MS
    ) {
      continue;
    }
    const key = row.company.toLowerCase();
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
      chunks.push(companyKeyList.slice(index, index + COMPANY_LOOKUP_CHUNK_SIZE));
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

    for (const rowsForChunk of chunkRows) {
      for (const row of rowsForChunk) {
        const existing = companyFirstSeen.get(row.company);
        if (!existing || row.firstSeenAt < existing) {
          companyFirstSeen.set(row.company, row.firstSeenAt);
        }
      }
    }
  }

  const companySet = new Set(
    interests.companies.map((company) => company.toLowerCase()),
  );
  const recommended: RecommendedJob[] = [];
  for (const row of uniqueRows) {
    const match = scoreJobForCandidate(row, profile, {
      now: nowMs,
      feedbackAdjustments,
    });
    if (match.eligibilityStatus === "ineligible") {
      continue;
    }
    if (
      targetsEntryOnly &&
      (row.experienceLevel === "senior" ||
        isSeniorJobTitle(row.title) ||
        (row.yearsMin != null && row.yearsMin >= 5))
    ) {
      continue;
    }

    const firstSeenMs = Date.parse(row.firstSeenAt);
    const isNewDiscovery =
      Number.isFinite(firstSeenMs) &&
      nowMs - firstSeenMs >= 0 &&
      nowMs - firstSeenMs <= NEW_DISCOVERY_WINDOW_MS;
    const isNewCompany = companyFirstSeen.has(row.company.toLowerCase());
    const lastCheckedMs = interests.lastCheckedAt
      ? Date.parse(interests.lastCheckedAt)
      : Number.NaN;
    const isNewSinceCheck =
      Number.isFinite(lastCheckedMs) &&
      Number.isFinite(firstSeenMs) &&
      firstSeenMs > lastCheckedMs;

    const score = match.overallMatch;
    let rankingScore = match.overallMatch;
    const reasons: string[] = [...match.reasons];
    if (profile.skills.length === 0 && interests.skills.length === 0) {
      reasons.push("Add technical skills to improve match precision");
    }

    const companyKey = row.company.toLowerCase();
    const slugKey = row.companySlug.toLowerCase();
    const isWatched =
      companySet.has(companyKey) || companySet.has(slugKey);
    if (isWatched) {
      rankingScore += 10;
      reasons.push("company");
    }

    let radarMatches = 0;
    if (radars.length > 0) {
      const radarTags = parseJobTagsInInterests(row.tagsJson);
      const tokens = textTokens(
        row.title,
        row.tagsText,
        row.descriptionSnippet,
        ...radarTags,
      );
      for (const radar of radars) {
        if (
          jobMatchesRadarFilters(row, radar.filters, nowMs, radarTags, tokens)
        ) {
          radarMatches += 1;
          reasons.push(`radar:${radar.name}`);
        }
      }
    }
    if (radarMatches > 0) {
      rankingScore += Math.min(radarMatches * SCORE_RADAR, MAX_RADAR_SCORE);
    }

    if (isNewDiscovery) {
      rankingScore += 3;
      reasons.push("new_discovery");
    }
    if (isNewCompany) {
      rankingScore += 2;
      reasons.push("new_company");
    }
    if (isNewSinceCheck) {
      rankingScore += 3;
      reasons.push("new_since_check");
    }

    if (score <= 0) {
      continue;
    }

    recommended.push({
      job: row,
      score,
      rankingScore,
      reasons: Array.from(new Set(reasons)),
      isNewDiscovery,
      isNewCompany,
      isNewSinceCheck,
      eligibilityStatus: match.eligibilityStatus,
      geoEligibility: match.geoEligibility,
      eligibilityReason: match.eligibilityReason,
      skillsMatch: match.skillsMatch,
      experienceMatch: match.experienceMatch,
      locationMatch: match.locationMatch,
      missingRequirements: match.missingRequirements,
      learningAlignedSkills: match.learningAlignedSkills,
      scoreBreakdown: match.scoreBreakdown,
      components: match.components,
    });
  }

  recommended.sort(compareRecommendedJobs);

  const groups = new Map<string, RecommendedJob[]>();
  for (const entry of recommended) {
    const key =
      entry.job.companySlug.toLowerCase() || entry.job.company.toLowerCase();
    const group = groups.get(key);
    if (group) {
      group.push(entry);
    } else {
      groups.set(key, [entry]);
    }
  }

  const companies: RecommendedCompany[] = [];
  for (const entries of groups.values()) {
    const first = entries[0];
    let topScore = 0;
    let isNewCompany = false;
    let latestFirstSeenAt = "";
    let latestPostedAt = "";
    const reasons: string[] = [];
    const workModes: WorkMode[] = [];
    const regions: Region[] = [];
    const roles: RoleCategory[] = [];

    for (const entry of entries) {
      if (entry.score > topScore) {
        topScore = entry.score;
      }
      if (entry.isNewCompany) {
        isNewCompany = true;
      }
      if (entry.job.firstSeenAt > latestFirstSeenAt) {
        latestFirstSeenAt = entry.job.firstSeenAt;
      }
      if (entry.job.postedAt > latestPostedAt) {
        latestPostedAt = entry.job.postedAt;
      }
      for (const reason of entry.reasons) {
        if (!reasons.includes(reason)) {
          reasons.push(reason);
        }
      }
      const mode = entry.job.workMode as WorkMode;
      if (!workModes.includes(mode)) {
        workModes.push(mode);
      }
      const region = entry.job.region as Region;
      if (!regions.includes(region)) {
        regions.push(region);
      }
      const role = entry.job.roleCategory as RoleCategory;
      if (!roles.includes(role)) {
        roles.push(role);
      }
    }

    const key = first.job.companySlug.toLowerCase() || first.job.company.toLowerCase();
    const isWatched =
      interests.companies.includes(key) ||
      interests.companies.includes(first.job.company.toLowerCase()) ||
      interests.companies.includes(first.job.companySlug.toLowerCase());

    companies.push({
      company: first.job.company,
      companySlug: first.job.companySlug,
      matchCount: entries.length,
      topScore,
      isNewCompany,
      isWatched,
      latestFirstSeenAt,
      latestPostedAt,
      workModes,
      regions,
      roles,
      reasons,
      sampleJobs: entries.slice(0, MAX_SAMPLE_JOBS),
    });
  }

  companies.sort((a, b) => {
    if (a.topScore !== b.topScore) {
      return b.topScore - a.topScore;
    }
    if (a.matchCount !== b.matchCount) {
      return b.matchCount - a.matchCount;
    }
    if (a.latestFirstSeenAt !== b.latestFirstSeenAt) {
      return a.latestFirstSeenAt < b.latestFirstSeenAt ? 1 : -1;
    }
    return 0;
  });

  return {
    jobs: recommended.slice(0, MAX_RECOMMENDATIONS),
    companies: companies.slice(0, MAX_RECOMMENDATIONS),
  };
}

export async function findRecommendedJobsForUser(
  env: Env,
  userId: string,
): Promise<RecommendedJob[]> {
  const result = await findInterestRecommendationsForUser(env, userId);
  return result.jobs;
}

export function jobMatchesRadarFilters(
  job: JobRow,
  filters: RadarFilters,
  nowMs: number,
  tags: readonly string[],
  tokens: ReadonlySet<string>,
): boolean {
  const modes = filters.modes && filters.modes.length > 0 ? filters.modes : filters.mode ? [filters.mode] : [];
  if (modes.length > 0 && !modes.includes(job.workMode as typeof modes[number])) {
    return false;
  }
  const roles = filters.roles && filters.roles.length > 0 ? filters.roles : filters.role ? [filters.role] : [];
  if (roles.length > 0 && !roles.includes(job.roleCategory as typeof roles[number])) {
    return false;
  }
  const regions = filters.regions && filters.regions.length > 0 ? filters.regions : filters.region ? [filters.region] : [];
  if (regions.length > 0 && !regions.includes(job.region as typeof regions[number])) {
    return false;
  }
  const exps = filters.exps && filters.exps.length > 0 ? filters.exps : filters.exp ? [filters.exp] : [];
  if (exps.length > 0) {
    const allowedLevels = new Set(
      exps.flatMap((exp) =>
        exp === "beginner" ? ["internship", "fresher"] : [exp],
      ),
    );
    if (!allowedLevels.has(job.experienceLevel)) {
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
  if (filters.locations && filters.locations.length > 0) {
    const location = job.location.toLowerCase();
    const jobRegion = job.region.toLowerCase();
    const matchedLocation = filters.locations.some((entry) => {
      const needle = entry.trim().toLowerCase();
      if (!needle) {
        return false;
      }
      if (needle === "remote" && job.workMode === "remote") {
        return true;
      }
      return location.includes(needle) || jobRegion === needle;
    });
    if (!matchedLocation) {
      return false;
    }
  }
  const queryTexts = [
    ...(filters.queries ?? []),
    ...(filters.q ? [filters.q] : []),
  ];
  if (queryTexts.length > 0) {
    const matchedQuery = queryTexts.some((text) => {
      const queryTokens = textTokens(text);
      if (queryTokens.size === 0) {
        return false;
      }
      for (const token of queryTokens) {
        if (!tokens.has(token)) {
          return false;
        }
      }
      return true;
    });
    if (!matchedQuery) {
      return false;
    }
  }
  if (filters.excludeTags && filters.excludeTags.length > 0) {
    if (
      filters.excludeTags.some(
        (tag) => tags.includes(tag) || tokens.has(tag),
      )
    ) {
      return false;
    }
  }
  const tagMatcher = (tag: string): boolean =>
    tags.includes(tag) || tokens.has(tag);
  if (
    filters.tags.length > 0 &&
    filters.tagMode === "any"
  ) {
    if (!filters.tags.some(tagMatcher)) {
      return false;
    }
  } else {
    for (const tag of filters.tags) {
      if (!tagMatcher(tag)) {
        return false;
      }
    }
  }
  return true;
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

function parseJsonRecord(value: string | null | undefined): Record<string, unknown> {
  if (!value) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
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

function parseJobTagsInInterests(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value || "[]");
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .filter((entry): entry is string => typeof entry === "string")
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean);
  } catch {
    return [];
  }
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
