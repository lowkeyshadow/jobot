import { and, asc, desc, eq, inArray, lt, notInArray, sql, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import * as schema from "./schema";
import {
  facetSnapshots,
  ingestRuns,
  jobs,
  sources,
  userJobStates,
  type JobRow,
  type NewJobRow,
} from "./schema";
import { sanitizeFtsQuery, sanitizeTagFtsQuery, combineFtsQueries } from "../lib/fts";import {
  buildInterestFilterConditions,
  buildOrFtsQuery,
  hasConfiguredInterests,
  type UserInterests,
} from "../lib/interests";
import { evaluateJobGeoEligibility, type GeoTarget, type JobLike } from "../lib/geo";
import {
  NON_TECHNICAL_JOB_TAGS,
  parseJobIntelligence,
  safeParseJson,
  toStringList,
  type JobIntelligence,
} from "../lib/jobIntel";
export {
  NON_TECHNICAL_JOB_TAGS,
  parseJobIntelligence,
  type JobIntelligence,
};
export type { JobRow } from "./schema";
import type {
  ExperienceLevel,
  IngestJob,
  IngestPayload,
  JobsQueryInput,
  Region,
  RoleCategory,
  SourceStat,
  WorkMode,
} from "../lib/validation";

const JOB_COLUMNS_PER_ROW = 33;
const SAFE_BOUND_PARAMS = 90;
const MAX_QUERY_BOUND_PARAMS = 88;
const MAX_QUERY_PAGE = 50;
const MAX_FETCH_LIMIT = 2_500;
const JOB_INSERT_CHUNK_SIZE = Math.floor(SAFE_BOUND_PARAMS / JOB_COLUMNS_PER_ROW);
const EXPIRE_CHUNK_SIZE = 80;
const BATCH_STATEMENT_LIMIT = 25;
const PRUNE_LIMIT = 50;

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

export type Database = DrizzleD1Database<typeof schema>;

export function getDb(d1: D1Database): Database {
  return drizzle(d1, { schema });
}

export interface ActiveJobHash {
  id: string;
  content_hash: string;
  last_seen_at: string;
  source: string;
}

export async function getActiveJobHashes(
  db: Database,
): Promise<ActiveJobHash[]> {
  return db
    .select({
      id: jobs.id,
      content_hash: jobs.contentHash,
      last_seen_at: jobs.lastSeenAt,
      source: jobs.source,
    })
    .from(jobs)
    .where(eq(jobs.isActive, true));
}

export interface JobPage {
  jobs: JobRow[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  hasNext: boolean;
  hasPrev: boolean;
}

export interface JobsQueryOptions {
  excludeHiddenForUserId?: string;
  hiddenJobIds?: string[];
  interests?: UserInterests | null;
}

export async function getHiddenJobIdsForUser(
  db: Database,
  userId: string,
): Promise<string[]> {
  const rows = await db
    .select({ jobId: userJobStates.jobId })
    .from(userJobStates)
    .where(
      and(
        eq(userJobStates.userId, userId),
        eq(userJobStates.state, "hidden"),
      ),
    );
  return rows.map((row) => row.jobId);
}

const SALARY_USD_MULTIPLIERS: Record<string, number> = {
  EUR: 1.08,
  GBP: 1.25,
  CHF: 1.12,
  CAD: 0.72,
  AUD: 0.65,
  SGD: 0.74,
  INR: 0.012,
  JPY: 0.0067,
  BRL: 0.18,
  MXN: 0.05,
  PLN: 0.25,
  RUB: 0.01,
};

const SALARY_USD_MULTIPLIER = sql.raw(
  "CASE upper(coalesce(jobs.salary_currency, 'USD')) " +
    Object.entries(SALARY_USD_MULTIPLIERS)
      .map(([currency, multiplier]) => `WHEN '${currency}' THEN ${multiplier}`)
      .join(" ") +
    " ELSE 1.0 END",
);

export function extractGeoScope(
  intelligenceJson: string | null | undefined,
): string {
  if (!intelligenceJson) {
    return "";
  }
  try {
    const parsed: unknown = JSON.parse(intelligenceJson);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return "";
    }
    const record = parsed as Record<string, unknown>;
    for (const key of ["geoScope", "geo_scope", "scope"]) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) {
        return value.trim().toLowerCase();
      }
    }
    return "";
  } catch {
    return "";
  }
}

export function computeSalaryUsdMax(
  salaryMin: number | null | undefined,
  salaryMax: number | null | undefined,
  salaryCurrency: string | null | undefined,
): number | null {
  const rawMax =
    typeof salaryMax === "number" && Number.isFinite(salaryMax)
      ? salaryMax
      : typeof salaryMin === "number" && Number.isFinite(salaryMin)
        ? salaryMin
        : null;
  if (rawMax === null) {
    return null;
  }
  const currency = (salaryCurrency ?? "USD").trim().toUpperCase() || "USD";
  const multiplier = SALARY_USD_MULTIPLIERS[currency] ?? 1.0;
  return Math.round(rawMax * multiplier);
}

const IC_ENGINEERING_QUERY_ROLES = new Set([
  "backend",
  "frontend",
  "fullstack",
  "swe",
  "mobile",
  "devops",
  "ai_ml",
  "security",
  "data",
]);

function buildUserSearchFtsQuery(
  q: string | undefined,
  queries: readonly string[] | undefined,
): string {
  const rawParts = [q ?? "", ...(queries ?? [])]
    .map((part) => sanitizeFtsQuery(part))
    .filter(Boolean);
  const uniqueParts = Array.from(new Set(rawParts));
  if (uniqueParts.length === 0) {
    return "";
  }
  if (uniqueParts.length === 1) {
    return uniqueParts[0];
  }
  return uniqueParts.map((part) => `(${part})`).join(" OR ");
}

function buildLocationFtsQuery(
  locations: readonly string[] | undefined,
): string {
  if (!locations || locations.length === 0) {
    return "";
  }
  const clauses: string[] = [];
  for (const location of locations) {
    const sanitized = sanitizeFtsQuery(location);
    if (!sanitized) {
      continue;
    }
    const columnClause = sanitized
      .split(" AND ")
      .map((token) => `location : ${token}`)
      .join(" AND ");
    const wrapped =
      columnClause.includes(" AND ") ? `(${columnClause})` : columnClause;
    if (!clauses.includes(wrapped)) {
      clauses.push(wrapped);
    }
  }
  return clauses.slice(0, 20).join(" OR ");
}

function requestsManagementTitle(
  q: string | undefined,
  queries: readonly string[] | undefined,
): boolean {
  const text = [q ?? "", ...(queries ?? [])].join(" ");
  return /\b(manager|management|director|vp|vice\s+president|head|lead|recruiter|talent|sales|chief|cto|ceo|founder|product|counsel|attorney|marketing|influencer|assistant|collections|designer)\b/i.test(
    text,
  );
}

function buildIcTitleExclusionFts(): string {
  const tokens = [
    "counsel",
    "attorney",
    "marketing",
    "influencer",
    "assistant",
    "collections",
    "recruiter",
    "director",
    "vp",
    "manager",
    "designer",
    "sales",
    "head",
    "talent",
    "chief",
    "cto",
    "ceo",
    "founder",
    "strategist",
    "support",
    "consultant",
    "consulting",
    "compliance",
    "investigations",
    "finops",
    "policy",
    "economics",
    "veeva",
  ];
  return tokens.map((token) => `title : "${token}"`).join(" OR ");
}

function getIndiaScopedRegions(
  input: JobsQueryInput,
  options: JobsQueryOptions = {},
): string[] | null {
  const requested: readonly string[] =
    input.regions && input.regions.length > 0
      ? input.regions
      : input.region
        ? [input.region]
        : options.interests && options.interests.regions.length > 0
          ? options.interests.regions
          : [];
  if (!requested.includes("india")) {
    return null;
  }
  if (!requested.every((region) => region === "india" || region === "global")) {
    return null;
  }
  return [...requested];
}

function isConfirmedIndiaEligibleGeo(job: JobRow): boolean {
  const result = evaluateJobGeoEligibility(job, {
    country: "IN",
    geoMode: "confirmed",
  });
  return result.eligibilityStatus === "eligible";
}

export function jobMatchesQueryFilter(
  job: JobRow,
  input: JobsQueryInput,
  nowMs: number = Date.now(),
): boolean {
  const workMode = (job.workMode ?? "").toLowerCase() as string;
  const roleCategory = (job.roleCategory ?? "").toLowerCase() as string;
  const region = (job.region ?? "").toLowerCase() as string;
  const experienceLevel = (job.experienceLevel ?? "").toLowerCase() as string;

  if (input.modes && input.modes.length > 0) {
    if (!input.modes.includes(workMode as WorkMode)) {
      return false;
    }
  } else if (input.mode && workMode !== input.mode) {
    return false;
  }

  if (input.roles && input.roles.length > 0) {
    if (!input.roles.includes(roleCategory as RoleCategory)) {
      return false;
    }
  } else if (input.role && roleCategory !== input.role) {
    return false;
  }

  if (input.regions && input.regions.length > 0) {
    if (!input.regions.includes(region as Region)) {
      return false;
    }
  } else if (input.region && region !== input.region) {
    return false;
  }

  const requestedExps: string[] = [];
  if (input.exps && input.exps.length > 0) {
    requestedExps.push(...input.exps);
  } else if (input.exp) {
    requestedExps.push(input.exp);
  }
  if (requestedExps.length > 0) {
    const expSet = new Set(
      requestedExps.flatMap((exp) =>
        exp === "beginner" ? ["internship", "fresher"] : [exp],
      ),
    );
    if (!expSet.has(experienceLevel as ExperienceLevel)) {
      return false;
    }
  }

  if (input.days) {
    const cutoff = nowMs - input.days * 24 * 60 * 60 * 1000;
    if (new Date(job.postedAt).getTime() < cutoff) {
      return false;
    }
  }

  const jobTags = toStringList(job.tagsJson ? safeParseJson(job.tagsJson) : []);
  if (input.tags.length > 0) {
    const matched =
      input.tagMode === "all"
        ? input.tags.every((tag) => jobTags.includes(tag))
        : input.tags.some((tag) => jobTags.includes(tag));
    if (!matched) {
      return false;
    }
  }
  if (input.excludeTags && input.excludeTags.length > 0) {
    if (input.excludeTags.some((tag) => jobTags.includes(tag))) {
      return false;
    }
  }

  if (input.excludeTerms && input.excludeTerms.length > 0) {
    const haystack = [job.title, job.descriptionSnippet, job.descriptionHtml]
      .filter((value): value is string => typeof value === "string")
      .join(" ")
      .toLowerCase();
    if (
      input.excludeTerms.some((term) =>
        haystack.includes(term.trim().toLowerCase()),
      )
    ) {
      return false;
    }
  }

  const requestedRoles: string[] =
    input.roles && input.roles.length > 0
      ? input.roles
      : input.role
        ? [input.role]
        : [];
  if (
    requestedRoles.length > 0 &&
    requestedRoles.every((role) => IC_ENGINEERING_QUERY_ROLES.has(role)) &&
    !requestsManagementTitle(input.q, input.queries)
  ) {
    const managementTokens = [
      "counsel",
      "attorney",
      "marketing",
      "influencer",
      "assistant",
      "collections",
      "recruiter",
      "director",
      "vp",
      "manager",
      "designer",
      "sales",
      "head",
      "talent",
      "chief",
      "cto",
      "ceo",
      "founder",
      "strategist",
      "support",
      "consultant",
      "consulting",
      "compliance",
      "investigations",
      "finops",
      "policy",
      "economics",
      "veeva",
    ];
    const titleText = (job.title ?? "").toLowerCase();
    if (managementTokens.some((token) => titleText.includes(token))) {
      return false;
    }
  }

  if (requestedExps.length > 0) {
    const expSet = new Set(requestedExps);
    const hasSenior = expSet.has("senior");
    const hasInternship =
      expSet.has("internship") || expSet.has("beginner");
    const searchText = [input.q ?? "", ...(input.queries ?? [])].join(" ");
    const explicitlyRequestsSenior = /\b(senior|sr\.?|staff|principal)\b/i.test(
      searchText,
    );
    const explicitlyRequestsIntern = /\b(intern|internship)\b/i.test(
      searchText,
    );
    const titleText = (job.title ?? "").toLowerCase();
    if (!hasSenior && !explicitlyRequestsSenior) {
      if (
        ["senior", "sr", "staff", "principal"].some((kw) =>
          titleText.includes(kw),
        )
      ) {
        return false;
      }
    }
    if (!hasInternship && !explicitlyRequestsIntern) {
      if (["intern", "internship"].some((kw) => titleText.includes(kw))) {
        return false;
      }
    }
  }

  if (
    input.eligibleCountry ||
    input.geoMode ||
    getIndiaScopedRegions(input)
  ) {
    const target: GeoTarget = {
      regions:
        input.regions && input.regions.length > 0
          ? input.regions
          : input.region
            ? [input.region]
            : [],
      country: input.eligibleCountry,
      workModes:
        input.modes && input.modes.length > 0
          ? input.modes
          : input.mode
            ? [input.mode]
            : [],
      geoMode: input.geoMode,
    };
    const result = evaluateJobGeoEligibility(job as unknown as JobLike, target);
    if (result.eligibilityStatus === "ineligible") {
      return false;
    }
    if (
      result.eligibilityStatus === "uncertain" &&
      input.geoMode === "confirmed"
    ) {
      return false;
    }
  }

  return true;
}

function normalizeDedupeTitle(title: string): string {
  let normalized = (title ?? "").toLowerCase();
  normalized = normalized.replace(
    /\s*\(\s*(?:remote|us|u\.s\.a?\.?|united states|india|eu|europe|global|worldwide)\s*\)\s*/g,
    " ",
  );
  for (let index = 0; index < 4; index += 1) {
    const stripped = normalized.replace(
      /[\s|:\-–—]+(?:remote|us|usa|u\.s\.a\.?|united states|india|eu|europe|global|worldwide)\s*$/,
      "",
    );
    if (stripped === normalized) {
      break;
    }
    normalized = stripped;
  }
  normalized = normalized.replace(/\s+remote\s*$/, "");
  normalized = normalized.replace(/[^a-z0-9]+/g, " ");
  return normalized.trim().replace(/\s+/g, " ");
}

function jobDedupeKey(job: JobRow): string {
  const canonicalKey = (job.canonicalKey ?? "").trim();
  if (canonicalKey) {
    return `canonical:${canonicalKey.toLowerCase()}`;
  }
  const companySource =
    (job.companySlug ?? "").trim() || (job.company ?? "").trim();
  const companyKey = companySource
    .toLowerCase()
    .replace(/\b(careers|jobs|hiring|team)\b\s*$/, "")
    .replace(/[^a-z0-9]+/g, "")
    .trim();
  return `${companyKey}:${normalizeDedupeTitle(job.title ?? "")}`;
}

function dedupeJobs(rows: JobRow[]): JobRow[] {
  const seen = new Set<string>();
  const result: JobRow[] = [];
  for (const row of rows) {
    const key = jobDedupeKey(row);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(row);
  }
  return result;
}

export function buildJobsWhereConditions(
  input: JobsQueryInput,
  options: JobsQueryOptions = {},
): { conditions: SQL[]; ftsQuery: string | undefined; isCompletelyUnfiltered: boolean } {
  const conditions: SQL[] = [eq(jobs.isActive, true)];
  let usedParams = 1;
  const ftsExclusionClauses: string[] = [];
  let ftsQuery: string | undefined;

  const locationQuery = buildLocationFtsQuery(input.locations);
  const requestedRoles: string[] =
    input.roles && input.roles.length > 0
      ? input.roles
      : input.role
        ? [input.role]
        : [];
  const requestedExps: string[] = [];
  if (input.exps && input.exps.length > 0) {
    requestedExps.push(...input.exps);
  } else if (input.exp) {
    requestedExps.push(input.exp);
  }
  const hasIcExclusion =
    requestedRoles.length > 0 &&
    requestedRoles.every((role) => IC_ENGINEERING_QUERY_ROLES.has(role)) &&
    !requestsManagementTitle(input.q, input.queries);
  const hasIndiaExclusion = Boolean(
    getIndiaScopedRegions(input, options) || input.eligibleCountry === "IN",
  );
  const sourceParamCount =
    input.sources && input.sources.length > 0
      ? input.sources.length
      : input.source
        ? 1
        : 0;
  const daysParamCount = input.days ? 1 : 0;
  const locationParamCount = locationQuery ? 1 : 0;
  const hiddenParamsReserve =
    options.hiddenJobIds !== undefined
      ? options.hiddenJobIds.length === 0
        ? 0
        : options.excludeHiddenForUserId
          ? 1
          : Math.min(options.hiddenJobIds.length, 40)
      : options.excludeHiddenForUserId
        ? 1
        : 0;

  const interests = options.interests ?? null;
  const useInterests = Boolean(
    interests && hasConfiguredInterests(interests),
  );

  if (useInterests && interests) {
    const effective = mergeInputIntoInterests(input, interests);
    const userFtsQuery = buildUserSearchFtsQuery(input.q, input.queries);
    const tagFtsQuery = sanitizeTagFtsQuery(input.tags, input.tagMode ?? "all");
    const skillsFtsQuery = buildOrFtsQuery(effective.skills);
    const conditionInterests = { ...effective, skills: [] };
    const combined = combineFtsQueries(
      userFtsQuery,
      tagFtsQuery,
      skillsFtsQuery,
    );
    if (combined) {
      ftsQuery = combined;
    }

    const nonCompanyInterestParams =
      effective.roles.length +
      effective.workModes.length +
      effective.regions.length +
      effective.experienceLevels.length +
      (effective.excludedSkills.length > 0 ? 1 : 0);
    const hasPotentialExclusion =
      hasIcExclusion || hasIndiaExclusion || requestedExps.length > 0;
    const reservedForRest =
      locationParamCount +
      sourceParamCount +
      daysParamCount +
      hiddenParamsReserve +
      (hasPotentialExclusion ? 1 : 0) +
      (ftsQuery ? 1 : 0);
    const maxCompanies = Math.max(
      0,
      Math.floor(
        (MAX_QUERY_BOUND_PARAMS -
          usedParams -
          nonCompanyInterestParams -
          reservedForRest) /
          2,
      ),
    );
    const appliedCompanies = Math.min(
      new Set(
        effective.companies.map((c) => c.trim().toLowerCase()).filter(Boolean),
      ).size,
      maxCompanies,
      20,
    );
    const interestConditions = buildInterestFilterConditions(
      conditionInterests,
      { maxCompanies },
    );
    for (const condition of interestConditions) {
      if (condition) {
        conditions.push(condition);
      }
    }
    usedParams += nonCompanyInterestParams + appliedCompanies * 2;
  } else {
    if (input.modes && input.modes.length > 0) {
      conditions.push(inArray(jobs.workMode, input.modes));
      usedParams += input.modes.length;
    } else if (input.mode) {
      conditions.push(eq(jobs.workMode, input.mode));
      usedParams += 1;
    }
    if (input.roles && input.roles.length > 0) {
      conditions.push(inArray(jobs.roleCategory, input.roles));
      usedParams += input.roles.length;
    } else if (input.role) {
      conditions.push(eq(jobs.roleCategory, input.role));
      usedParams += 1;
    }
    if (input.regions && input.regions.length > 0) {
      conditions.push(inArray(jobs.region, input.regions));
      usedParams += input.regions.length;
    } else if (input.region) {
      conditions.push(eq(jobs.region, input.region));
      usedParams += 1;
    }
    if (input.exps && input.exps.length > 0) {
      const expValues = Array.from(
        new Set(
          input.exps.flatMap((exp) =>
            exp === "beginner" ? ["internship", "fresher"] : [exp],
          ),
        ),
      );
      conditions.push(inArray(jobs.experienceLevel, expValues));
      usedParams += expValues.length;
    } else if (input.exp) {
      if (input.exp === "beginner") {
        conditions.push(
          inArray(jobs.experienceLevel, ["internship", "fresher"]),
        );
        usedParams += 2;
      } else {
        conditions.push(eq(jobs.experienceLevel, input.exp));
        usedParams += 1;
      }
    }
    if (input.salaryOnly) {
      conditions.push(
        sql`(jobs.salary_min IS NOT NULL OR jobs.salary_max IS NOT NULL)`,
      );
    }
    if (input.minSalary != null && input.minSalary > 0) {
      conditions.push(
        sql`(COALESCE(jobs.salary_min, jobs.salary_max) * (${SALARY_USD_MULTIPLIER})) >= ${input.minSalary}`,
      );
      usedParams += 1;
    }
    const query = buildUserSearchFtsQuery(input.q, input.queries);
    const tagQuery = sanitizeTagFtsQuery(input.tags, input.tagMode ?? "all");
    const combined = combineFtsQueries(query, tagQuery);
    if (combined) {
      ftsQuery = combined;
    }
  }

  if (locationQuery) {
    conditions.push(
      sql`jobs.rowid IN (SELECT rowid FROM jobs_fts WHERE jobs_fts MATCH ${locationQuery})`,
    );
    usedParams += 1;
  }

  if (hasIcExclusion) {
    ftsExclusionClauses.push(buildIcTitleExclusionFts());
  }

  if (requestedExps.length > 0) {
    const expSet = new Set(requestedExps);
    const hasSenior = expSet.has("senior");
    const hasInternship =
      expSet.has("internship") || expSet.has("beginner");
    const searchText = [input.q ?? "", ...(input.queries ?? [])].join(" ");
    const explicitlyRequestsSenior = /\b(senior|sr\.?|staff|principal)\b/i.test(
      searchText,
    );
    const explicitlyRequestsIntern = /\b(intern|internship)\b/i.test(
      searchText,
    );

    const exclusionParts: string[] = [];
    if (!hasSenior && !explicitlyRequestsSenior) {
      exclusionParts.push(
        "title : \"senior\"",
        "title : \"sr\"",
        "title : \"staff\"",
        "title : \"principal\"",
      );
    }
    if (!hasInternship && !explicitlyRequestsIntern) {
      exclusionParts.push("title : \"intern\"", "title : \"internship\"");
    }
    if (exclusionParts.length > 0) {
      ftsExclusionClauses.push(exclusionParts.join(" OR "));
    }
  }

  if (hasIndiaExclusion) {
    conditions.push(
      sql`NOT (
        jobs.geo_scope IN ('remote_us_only', 'remote_eu_only')
        OR (
          jobs.geo_scope = ''
          AND (
            lower(coalesce(jobs.intelligence_json, '')) LIKE '%remote_us_only%'
            OR lower(coalesce(jobs.intelligence_json, '')) LIKE '%remote_eu_only%'
          )
        )
      )`,
    );
    ftsExclusionClauses.push(
      'location : "us only"',
      'location : "united states only"',
      'description_snippet : "us only"',
      'description_snippet : "united states only"',
      'description_snippet : "authorized to work in the united states"',
      'description_snippet : "must reside in the us"',
      'description_snippet : "must be located in the us"',
      'location : "eu only"',
      'location : "europe only"',
      'description_snippet : "eu only"',
      'description_snippet : "europe only"',
      'description_snippet : "must reside in europe"',
    );
  }

  if (input.sources && input.sources.length > 0) {
    conditions.push(inArray(jobs.source, input.sources));
    usedParams += input.sources.length;
  } else if (input.source) {
    conditions.push(eq(jobs.source, input.source));
    usedParams += 1;
  }
  if (input.days) {
    const cutoff = new Date(
      Date.now() - input.days * 24 * 60 * 60 * 1000,
    ).toISOString();
    conditions.push(sql`jobs.posted_at >= ${cutoff}`);
    usedParams += 1;
  }

  if (!useInterests && input.excludeTags && input.excludeTags.length > 0) {
    const excludeQuery = sanitizeTagFtsQuery(input.excludeTags, "any");
    if (excludeQuery) {
      ftsExclusionClauses.push(excludeQuery);
    }
  }

  const reservedAfterHidden =
    (ftsExclusionClauses.length > 0 ? 1 : 0) + (ftsQuery ? 1 : 0);
  const remainingForHidden = Math.max(
    0,
    MAX_QUERY_BOUND_PARAMS - usedParams - reservedAfterHidden,
  );

  if (options.hiddenJobIds !== undefined) {
    if (
      options.hiddenJobIds.length > 0 &&
      options.hiddenJobIds.length <= 40 &&
      options.hiddenJobIds.length <= remainingForHidden
    ) {
      conditions.push(notInArray(jobs.id, options.hiddenJobIds));
    } else if (options.hiddenJobIds.length > 0 && options.excludeHiddenForUserId) {
      conditions.push(
        sql`NOT EXISTS (SELECT 1 FROM user_job_states WHERE user_id = ${options.excludeHiddenForUserId} AND job_id = jobs.id AND state = 'hidden')`,
      );
    } else if (options.hiddenJobIds.length > 0 && remainingForHidden > 0) {
      const cappedHidden = options.hiddenJobIds.slice(0, remainingForHidden);
      conditions.push(notInArray(jobs.id, cappedHidden));
    }
  } else if (options.excludeHiddenForUserId) {
    conditions.push(
      sql`NOT EXISTS (SELECT 1 FROM user_job_states WHERE user_id = ${options.excludeHiddenForUserId} AND job_id = jobs.id AND state = 'hidden')`,
    );
  }

  if (ftsExclusionClauses.length > 0) {
    const combinedExclusion =
      ftsExclusionClauses.length > 1
        ? ftsExclusionClauses.map((clause) => `(${clause})`).join(" OR ")
        : ftsExclusionClauses[0];
    conditions.push(
      sql`jobs.rowid NOT IN (SELECT rowid FROM jobs_fts WHERE jobs_fts MATCH ${combinedExclusion})`,
    );
  }

  if (ftsQuery) {
    conditions.push(
      sql`jobs.rowid IN (SELECT rowid FROM jobs_fts WHERE jobs_fts MATCH ${ftsQuery})`,
    );
  }

  const hasHiddenFilter =
    options.hiddenJobIds !== undefined
      ? options.hiddenJobIds.length > 0
      : Boolean(options.excludeHiddenForUserId);

  const isCompletelyUnfiltered =
    !input.q &&
    !input.queries?.length &&
    !input.locations?.length &&
    !input.mode &&
    !input.modes?.length &&
    !input.role &&
    !input.roles?.length &&
    !input.region &&
    !input.regions?.length &&
    !input.exp &&
    !input.exps?.length &&
    input.tags.length === 0 &&
    !input.days &&
    !input.salaryOnly &&
    !input.minSalary &&
    !input.source &&
    !input.sources?.length &&
    !hasHiddenFilter &&
    !useInterests &&
    (!input.excludeTags || input.excludeTags.length === 0) &&
    !input.eligibleCountry &&
    !input.geoMode &&
    (!input.excludeTerms || input.excludeTerms.length === 0);

  return { conditions, ftsQuery, isCompletelyUnfiltered };
}

export async function queryJobs(
  db: Database,
  input: JobsQueryInput,
  options: JobsQueryOptions = {},
): Promise<JobPage> {
  const resolvedOptions =
    options.excludeHiddenForUserId && options.hiddenJobIds === undefined
      ? {
          ...options,
          hiddenJobIds: await getHiddenJobIdsForUser(
            db,
            options.excludeHiddenForUserId,
          ),
        }
      : options;
  const { conditions, isCompletelyUnfiltered } = buildJobsWhereConditions(
    input,
    resolvedOptions,
  );

  const where = and(...conditions);
  const page = Math.min(MAX_QUERY_PAGE, Math.max(1, input.page));
  const pageSize = Math.min(50, Math.max(1, input.pageSize));
  const offset = (page - 1) * pageSize;
  const indiaScoped =
    Boolean(getIndiaScopedRegions(input, options)) || input.eligibleCountry === "IN";
  const indiaOrderClause: SQL[] = indiaScoped
    ? [
        asc(
          sql`CASE WHEN jobs.region = 'india' OR jobs.geo_scope = 'remote_worldwide' THEN 0 WHEN lower(coalesce(jobs.intelligence_json, '')) LIKE '%remote_worldwide%' OR lower(coalesce(jobs.intelligence_json, '')) LIKE '%india%' OR lower(coalesce(jobs.intelligence_json, '')) LIKE '%"in"%' THEN 0 ELSE 1 END`,
        ),
      ]
    : [];

  let orderByClause: SQL[];
  if (input.sort === "best_match") {
    orderByClause = [
      ...indiaOrderClause,
      desc(jobs.qualityScore),
      asc(
        sql`CASE jobs.work_mode WHEN 'remote' THEN 0 WHEN 'hybrid' THEN 1 WHEN 'unknown' THEN 2 ELSE 3 END`,
      ),
      desc(jobs.postedAt),
      desc(jobs.id),
    ];
  } else if (input.sort === "newest") {
    orderByClause = [...indiaOrderClause, desc(jobs.postedAt), desc(jobs.id)];
  } else if (input.sort === "salary_desc") {
    orderByClause = [
      ...indiaOrderClause,
      sql`CASE WHEN COALESCE(jobs.salary_usd_max, jobs.salary_max, jobs.salary_min) IS NOT NULL THEN 0 ELSE 1 END`,
      desc(
        sql`COALESCE(jobs.salary_usd_max, (COALESCE(jobs.salary_max, jobs.salary_min) * (${SALARY_USD_MULTIPLIER})))`,
      ),
      desc(jobs.postedAt),
      desc(jobs.id),
    ];
  } else {
    orderByClause = [
      ...indiaOrderClause,
      asc(
        sql`CASE jobs.work_mode WHEN 'remote' THEN 0 WHEN 'hybrid' THEN 1 WHEN 'unknown' THEN 2 ELSE 3 END`,
      ),
      desc(jobs.postedAt),
      desc(jobs.id),
    ];
  }

  // Fetch an extra window from the start so duplicates (and restricted
  // non-India rows) removed in JS do not shrink the requested page.
  let fetchLimit = Math.max(
    pageSize,
    page === 1 ? pageSize * 3 : offset + pageSize * 2,
  );
  if (indiaScoped) {
    fetchLimit = Math.max(fetchLimit, 300);
  }
  fetchLimit = Math.min(MAX_FETCH_LIMIT, fetchLimit);
  const rowsQuery = db
    .select(slimJobColumns())
    .from(jobs)
    .where(where)
    .orderBy(...orderByClause)
    .limit(fetchLimit);

  const countQuery = isCompletelyUnfiltered
    ? db
        .select({
          total: sql<number>`coalesce(sum(${sources.activeCount}), 0)`,
        })
        .from(sources)
    : db
        .select({ count: sql<number>`count(*)` })
        .from(jobs)
        .where(where);

  let rowsResult: unknown;
  let countRows: unknown;
  if (isCompletelyUnfiltered) {
    [rowsResult, countRows] = await Promise.all([rowsQuery, countQuery]);
  } else {
    rowsResult = await rowsQuery;
    const fetchedCount = Array.isArray(rowsResult) ? rowsResult.length : 0;
    if (fetchedCount >= fetchLimit) {
      countRows = await countQuery;
    }
  }
  const rows: JobRow[] = Array.isArray(rowsResult)
    ? rowsResult.map((row) => ({ ...row, descriptionHtml: "" }))
    : [];

  const countRow = (Array.isArray(countRows) ? countRows[0] : undefined) as
    | { total?: number; count?: number }
    | undefined;
  let total: number;
  let usedSummedTotal = false;
  if (isCompletelyUnfiltered) {
    const summedTotal = Number(countRow?.total ?? 0);
    if (summedTotal > 0) {
      total = summedTotal;
      usedSummedTotal = true;
    } else if (rows.length > 0) {
      const fallbackRows = await db
        .select({ count: sql<number>`count(*)` })
        .from(jobs)
        .where(where);
      total = Number(fallbackRows[0]?.count ?? 0);
    } else {
      total = 0;
    }
  } else if (countRow !== undefined) {
    total = Number(countRow.count ?? 0);
  } else {
    total = 0;
  }

  let processedRows = rows;
  processedRows = dedupeJobs(processedRows);

  const needsJsFilter =
    Boolean(input.eligibleCountry) ||
    Boolean(input.geoMode) ||
    Boolean(input.excludeTerms?.length) ||
    Boolean(getIndiaScopedRegions(input));

  if (needsJsFilter) {
    processedRows = processedRows.filter((job) =>
      jobMatchesQueryFilter(job, input, Date.now()),
    );
  }

  if (indiaScoped) {
    processedRows = processedRows
      .map((job, index) => ({ job, index }))
      .sort((a, b) => {
        const tierA = isConfirmedIndiaEligibleGeo(a.job) ? 0 : 1;
        const tierB = isConfirmedIndiaEligibleGeo(b.job) ? 0 : 1;
        return tierA !== tierB ? tierA - tierB : a.index - b.index;
      })
      .map((entry) => entry.job);
  }

  const fetchedAllRows =
    !usedSummedTotal && (rows.length < fetchLimit || rows.length >= total);
  if (fetchedAllRows) {
    total = processedRows.length;
  }
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const pageRows = processedRows.slice(offset, offset + pageSize);

  return {
    jobs: pageRows,
    page,
    pageSize,
    total,
    totalPages,
    hasNext: page < totalPages,
    hasPrev: page > 1,
  };
}

export async function countJobs(
  db: Database,
  input: JobsQueryInput,
  options: JobsQueryOptions = {},
): Promise<number> {
  const resolvedOptions =
    options.excludeHiddenForUserId && options.hiddenJobIds === undefined
      ? {
          ...options,
          hiddenJobIds: await getHiddenJobIdsForUser(
            db,
            options.excludeHiddenForUserId,
          ),
        }
      : options;
  const { conditions, isCompletelyUnfiltered } = buildJobsWhereConditions(
    input,
    resolvedOptions,
  );

  const where = and(...conditions);

  if (isCompletelyUnfiltered) {
    const rows = await db
      .select({
        total: sql<number>`coalesce(sum(${sources.activeCount}), 0)`,
      })
      .from(sources);
    const countRow = rows[0] as { total?: number } | undefined;
    const summedTotal = Number(countRow?.total ?? 0);
    if (summedTotal > 0) {
      return summedTotal;
    }
  }

  const rows = await db
    .select({ count: sql<number>`count(*)` })
    .from(jobs)
    .where(where);
  return Number(rows[0]?.count ?? 0);
}

export interface JobFacets {
  totalActive: number;
  workModes: Array<{ value: string; count: number }>;
  roleCategories: Array<{ value: string; count: number }>;
  regions: Array<{ value: string; count: number }>;
  experienceLevels: Array<{ value: string; count: number }>;
  sources: Array<{ value: string; count: number }>;
  topTags: string[];
  tagCounts: Record<string, number>;
}

async function computeLiveJobFacets(db: Database): Promise<JobFacets> {
  const [workModes, roleCategories, regions, experienceLevels, sourcesRows, tagsRows] = await Promise.all([
    db
      .select({
        value: jobs.workMode,
        count: sql<number>`count(*)`,
      })
      .from(jobs)
      .where(eq(jobs.isActive, true))
      .groupBy(jobs.workMode),
    db
      .select({
        value: jobs.roleCategory,
        count: sql<number>`count(*)`,
      })
      .from(jobs)
      .where(eq(jobs.isActive, true))
      .groupBy(jobs.roleCategory),
    db
      .select({
        value: jobs.region,
        count: sql<number>`count(*)`,
      })
      .from(jobs)
      .where(eq(jobs.isActive, true))
      .groupBy(jobs.region),
    db
      .select({
        value: jobs.experienceLevel,
        count: sql<number>`count(*)`,
      })
      .from(jobs)
      .where(eq(jobs.isActive, true))
      .groupBy(jobs.experienceLevel),
    db
      .select({
        value: jobs.source,
        count: sql<number>`count(*)`,
      })
      .from(jobs)
      .where(eq(jobs.isActive, true))
      .groupBy(jobs.source),
    db
      .select({
        tagsText: jobs.tagsText,
      })
      .from(jobs)
      .where(and(eq(jobs.isActive, true), sql`${jobs.tagsText} != ''`))
      .limit(5000),
  ]);

  const tagCounts = new Map<string, number>();
  for (const row of tagsRows) {
    if (row.tagsText) {
      for (const tag of row.tagsText.split(" ")) {
        const normalized = tag.trim().toLowerCase();
        if (normalized) {
          tagCounts.set(normalized, (tagCounts.get(normalized) ?? 0) + 1);
        }
      }
    }
  }

  const tagCountsObject: Record<string, number> = {};
  const sortedEntries = Array.from(tagCounts.entries()).sort((a, b) => b[1] - a[1]);
  for (const [tag, count] of sortedEntries) {
    tagCountsObject[tag] = count;
  }
  const topTags = sortedEntries.slice(0, 100).map(([tag]) => tag);
  const totalActive = workModes.reduce((sum, row) => sum + Number(row.count), 0);

  return {
    totalActive,
    workModes: workModes.map((w) => ({ value: w.value, count: Number(w.count) })),
    roleCategories: roleCategories.map((r) => ({ value: r.value, count: Number(r.count) })),
    regions: regions.map((r) => ({ value: r.value, count: Number(r.count) })),
    experienceLevels: experienceLevels.map((e) => ({ value: e.value, count: Number(e.count) })),
    sources: sourcesRows.map((s) => ({ value: s.value, count: Number(s.count) })),
    topTags,
    tagCounts: tagCountsObject,
  };
}

function isJobFacets(value: unknown): value is JobFacets {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const candidate = value as Partial<JobFacets>;
  return (
    typeof candidate.totalActive === "number" &&
    Array.isArray(candidate.workModes) &&
    Array.isArray(candidate.roleCategories) &&
    Array.isArray(candidate.regions) &&
    Array.isArray(candidate.experienceLevels) &&
    Array.isArray(candidate.sources) &&
    Array.isArray(candidate.topTags) &&
    candidate.tagCounts !== null &&
    typeof candidate.tagCounts === "object" &&
    !Array.isArray(candidate.tagCounts)
  );
}

export async function saveFacetSnapshot(
  db: Database,
  facets: JobFacets,
  updatedAt: string,
): Promise<void> {
  await db
    .insert(facetSnapshots)
    .values({
      id: 1,
      snapshotJson: JSON.stringify(facets),
      updatedAt,
    })
    .onConflictDoUpdate({
      target: facetSnapshots.id,
      set: {
        snapshotJson: sql`excluded.snapshot_json`,
        updatedAt: sql`excluded.updated_at`,
      },
    });
}

export async function refreshFacetSnapshot(
  db: Database,
): Promise<JobFacets | null> {
  try {
    const facets = await computeLiveJobFacets(db);
    await saveFacetSnapshot(db, facets, new Date().toISOString());
    return facets;
  } catch {
    return null;
  }
}

export async function getJobFacets(db: Database): Promise<JobFacets> {
  try {
    const rows = await db
      .select({ snapshotJson: facetSnapshots.snapshotJson })
      .from(facetSnapshots)
      .where(eq(facetSnapshots.id, 1))
      .limit(1);
    const raw = rows[0]?.snapshotJson;
    if (typeof raw === "string" && raw.length > 0) {
      const parsed: unknown = JSON.parse(raw);
      if (isJobFacets(parsed)) {
        return parsed;
      }
    }
  } catch {
    // Fall back to live facet aggregation when snapshot table/row is missing or malformed.
  }
  return computeLiveJobFacets(db);
}

function mergeInputIntoInterests(
  input: JobsQueryInput,
  interests: UserInterests,
): UserInterests {
  const merged: UserInterests = { ...interests };
  if (input.modes && input.modes.length > 0) {
    merged.workModes = input.modes;
  } else if (input.mode) {
    merged.workModes = [input.mode];
  }
  if (input.roles && input.roles.length > 0) {
    merged.roles = input.roles;
  } else if (input.role) {
    merged.roles = [input.role];
  }
  if (input.regions && input.regions.length > 0) {
    merged.regions = input.regions;
  } else if (input.region) {
    merged.regions = [input.region];
  }
  if (input.exp) {
    merged.experienceLevels =
      input.exp === "beginner" ? ["internship", "fresher"] : [input.exp];
  }
  if (input.exps && input.exps.length > 0) {
    merged.experienceLevels = input.exps.flatMap((exp) =>
      exp === "beginner" ? ["internship", "fresher"] : [exp],
    );
  }
  merged.salaryOnly = input.salaryOnly || interests.salaryOnly;
  const excluded = new Set<string>(interests.excludedSkills);
  for (const tag of input.excludeTags ?? []) {
    excluded.add(tag.trim().toLowerCase());
  }
  merged.excludedSkills = Array.from(excluded);
  return merged;
}

export interface RadarSourceSummary {
  key: string;
  adapter: string;
  label: string;
  activeCount: number;
  lastStatus: string;
  lastError: string | null;
  lastRunAt: string | null;
}

export interface RadarFailedSource {
  key: string;
  adapter: string;
  label: string;
  lastError: string | null;
  lastRunAt: string | null;
}

export interface RadarLastRun {
  startedAt: string;
  finishedAt: string | null;
  status: string;
  fetchedCount: number;
  insertedCount: number;
  updatedCount: number;
  expiredCount: number;
  durationMs: number;
  duplicateCount: number;
  notes: unknown;
}

export interface RadarTelemetry {
  lastIngestAt: string | null;
  lastIngestStatus: string | null;
  lastCompletedIngestAt: string | null;
  activeJobs: number;
  activeSources: number;
  totalSources: number;
  sources: RadarSourceSummary[];
  healthySources: number;
  failedSourcesCount: number;
  pendingSourcesCount: number;
  failedSources: RadarFailedSource[];
  lastSuccessfulIngestAt: string | null;
  lastRun: RadarLastRun | null;
}

function parseIngestRunNotes(notes: string | null | undefined): {
  parsed: unknown;
  duplicateCount: number;
  deferredJobs: number;
  budgetExhausted: boolean;
} {
  if (notes == null || notes === "") {
    return { parsed: notes ?? null, duplicateCount: 0, deferredJobs: 0, budgetExhausted: false };
  }
  try {
    const parsed: unknown = JSON.parse(notes);
    let duplicateCount = 0;
    let deferredJobs = 0;
    let budgetExhausted = false;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      for (const key of [
        "duplicateCount",
        "duplicate_count",
        "duplicates",
        "duplicateJobs",
        "duplicate_jobs",
      ]) {
        const value = record[key];
        if (typeof value === "number" && Number.isFinite(value)) {
          duplicateCount = Math.trunc(value);
          break;
        }
        if (typeof value === "string" && value.trim()) {
          const numeric = Number(value);
          if (Number.isFinite(numeric)) {
            duplicateCount = Math.trunc(numeric);
            break;
          }
        }
      }
      for (const key of ["deferredJobs", "deferred_jobs"]) {
        const value = record[key];
        if (typeof value === "number" && Number.isFinite(value)) {
          deferredJobs = Math.trunc(value);
          break;
        }
        if (typeof value === "string" && value.trim()) {
          const numeric = Number(value);
          if (Number.isFinite(numeric)) {
            deferredJobs = Math.trunc(numeric);
            break;
          }
        }
      }
      for (const key of ["budgetExhausted", "budget_exhausted"]) {
        const value = record[key];
        if (typeof value === "boolean") {
          budgetExhausted = value;
          break;
        }
        if (typeof value === "string") {
          budgetExhausted = value.trim().toLowerCase() === "true";
          break;
        }
      }
    }
    return { parsed, duplicateCount, deferredJobs, budgetExhausted };
  } catch {
    return { parsed: notes, duplicateCount: 0, deferredJobs: 0, budgetExhausted: false };
  }
}

export interface GetRadarTelemetryOptions {
  includeSources?: boolean;
  activeJobsCount?: number;
}

interface SourceAggregateRow {
  totalSources: number;
  activeSources: number;
  healthySources: number;
  failedSourcesCount: number;
  pendingSourcesCount: number;
  activeJobsSum: number;
}

export async function getRadarTelemetry(
  db: Database,
  options: GetRadarTelemetryOptions = {},
): Promise<RadarTelemetry> {
  const includeSources = options.includeSources ?? true;

  const providedActiveJobsCount =
    typeof options.activeJobsCount === "number"
      ? options.activeJobsCount
      : undefined;
  const activeJobsPromise: Promise<number> =
    providedActiveJobsCount !== undefined
      ? Promise.resolve(providedActiveJobsCount)
      : includeSources
        ? (async () => {
            const rows = await db
              .select({ count: sql<number>`count(*)` })
              .from(jobs)
              .where(eq(jobs.isActive, true));
            return Number(rows[0]?.count ?? 0);
          })()
        : Promise.resolve(0);

  const sourceQuery = includeSources
    ? db
        .select({
          key: sources.key,
          adapter: sources.adapter,
          label: sources.label,
          activeCount: sources.activeCount,
          lastStatus: sources.lastStatus,
          lastError: sources.lastError,
          lastRunAt: sources.lastRunAt,
        })
        .from(sources)
        .orderBy(desc(sources.activeCount), sources.key)
    : db
        .select({
          totalSources: sql<number>`count(*)`,
          activeSources: sql<number>`coalesce(sum(case when ${sources.activeCount} > 0 and ${sources.lastStatus} != 'error' then 1 else 0 end), 0)`,
          healthySources: sql<number>`coalesce(sum(case when ${sources.lastStatus} in ('ok', 'not_modified') then 1 else 0 end), 0)`,
          failedSourcesCount: sql<number>`coalesce(sum(case when ${sources.lastStatus} = 'error' then 1 else 0 end), 0)`,
          pendingSourcesCount: sql<number>`coalesce(sum(case when ${sources.lastStatus} = 'pending' then 1 else 0 end), 0)`,
          activeJobsSum: sql<number>`coalesce(sum(${sources.activeCount}), 0)`,
        })
        .from(sources);

  // One query returns both the latest run and the latest successful run
  // (one or two rows), keeping the telemetry prepare budget unchanged.
  const runQuery = db
    .select({
      startedAt: ingestRuns.startedAt,
      finishedAt: ingestRuns.finishedAt,
      status: ingestRuns.status,
      fetchedCount: ingestRuns.fetchedCount,
      insertedCount: ingestRuns.insertedCount,
      updatedCount: ingestRuns.updatedCount,
      expiredCount: ingestRuns.expiredCount,
      durationMs: ingestRuns.durationMs,
      notes: ingestRuns.notes,
    })
    .from(ingestRuns)
    .where(
      sql`${ingestRuns.id} IN (SELECT id FROM ingest_runs ORDER BY started_at DESC, id DESC LIMIT 1) OR ${ingestRuns.id} IN (SELECT id FROM ingest_runs WHERE status IN ('ok', 'success') ORDER BY started_at DESC, id DESC LIMIT 1)`,
    )
    .orderBy(desc(ingestRuns.startedAt), desc(ingestRuns.id));

  const [liveActiveJobs, sourceResult, runResult] = await Promise.all([
    activeJobsPromise,
    sourceQuery,
    runQuery,
  ]);

  let activeJobs = liveActiveJobs;
  if (providedActiveJobsCount === undefined && !includeSources) {
    const aggregateRow = (Array.isArray(sourceResult)
      ? sourceResult[0]
      : undefined) as { activeJobsSum?: number } | undefined;
    const summedActiveJobs = Number(aggregateRow?.activeJobsSum ?? 0);
    if (summedActiveJobs > 0) {
      activeJobs = summedActiveJobs;
    } else {
      const fallbackRows = await db
        .select({ count: sql<number>`count(*)` })
        .from(jobs)
        .where(eq(jobs.isActive, true));
      activeJobs = Number(fallbackRows[0]?.count ?? 0);
    }
  }

  const runRows = Array.isArray(runResult) ? runResult : [];
  const lastRunRow = runRows[0];
  const successfulRunRow = runRows.find(
    (row) => row.status === "ok" || row.status === "success",
  );
  const lastSuccessfulIngestAt =
    successfulRunRow?.finishedAt ?? successfulRunRow?.startedAt ?? null;
  const lastCompletedIngestAt =
    lastRunRow?.finishedAt ?? lastSuccessfulIngestAt ?? null;

  let lastRun: RadarLastRun | null = null;
  if (lastRunRow) {
    const { parsed: parsedNotes, duplicateCount } = parseIngestRunNotes(
      lastRunRow.notes,
    );
    lastRun = {
      startedAt: lastRunRow.startedAt,
      finishedAt: lastRunRow.finishedAt,
      status: lastRunRow.status,
      fetchedCount: Number(lastRunRow.fetchedCount ?? 0),
      insertedCount: Number(lastRunRow.insertedCount ?? 0),
      updatedCount: Number(lastRunRow.updatedCount ?? 0),
      expiredCount: Number(lastRunRow.expiredCount ?? 0),
      durationMs: Number(lastRunRow.durationMs ?? 0),
      duplicateCount,
      notes: parsedNotes,
    };
  }

  if (includeSources) {
    const sourceRows = Array.isArray(sourceResult)
      ? (sourceResult as unknown as RadarSourceSummary[])
      : [];
    const failedSources: RadarFailedSource[] = sourceRows
      .filter((source) => source.lastStatus === "error")
      .slice(0, 50)
      .map((source) => ({
        key: source.key,
        adapter: source.adapter ?? "",
        label: source.label,
        lastError: source.lastError ?? null,
        lastRunAt: source.lastRunAt ?? null,
      }));

    return {
      lastIngestAt: lastRunRow?.finishedAt ?? lastRunRow?.startedAt ?? null,
      lastIngestStatus: lastRunRow?.status ?? null,
      lastCompletedIngestAt,
      activeJobs,
      activeSources: sourceRows.filter(
        (source) => source.activeCount > 0 && source.lastStatus !== "error",
      ).length,
      totalSources: sourceRows.length,
      sources: sourceRows,
      healthySources: sourceRows.filter((source) =>
        ["ok", "not_modified"].includes(source.lastStatus),
      ).length,
      failedSourcesCount: sourceRows.filter(
        (source) => source.lastStatus === "error",
      ).length,
      pendingSourcesCount: sourceRows.filter(
        (source) => source.lastStatus === "pending",
      ).length,
      failedSources,
      lastSuccessfulIngestAt,
      lastRun,
    };
  }

  const aggregateRows = Array.isArray(sourceResult)
    ? (sourceResult as unknown as SourceAggregateRow[])
    : [];
  const aggregate = aggregateRows[0] ?? {
    totalSources: 0,
    activeSources: 0,
    healthySources: 0,
    failedSourcesCount: 0,
    pendingSourcesCount: 0,
    activeJobsSum: 0,
  };

  return {
    lastIngestAt: lastRunRow?.finishedAt ?? lastRunRow?.startedAt ?? null,
    lastIngestStatus: lastRunRow?.status ?? null,
    lastCompletedIngestAt,
    activeJobs,
    activeSources: Number(aggregate.activeSources ?? 0),
    totalSources: Number(aggregate.totalSources ?? 0),
    sources: [],
    healthySources: Number(aggregate.healthySources ?? 0),
    failedSourcesCount: Number(aggregate.failedSourcesCount ?? 0),
    pendingSourcesCount: Number(aggregate.pendingSourcesCount ?? 0),
    failedSources: [],
    lastSuccessfulIngestAt,
    lastRun,
  };
}

export interface IngestApplyResult {
  jobs_upserted: number;
  jobs_expired: number;
  sources_updated: number;
  rows_written: number;
  jobs_pruned: number;
  run_recorded: boolean;
  applied_at: string;
}

export async function applyIngestBatch(
  db: Database,
  payload: IngestPayload,
): Promise<IngestApplyResult> {
  const appliedAt = new Date().toISOString();
  const statements: BatchItem<"sqlite">[] = [];
  let pruneStatementIndex: number | null = null;

  if (payload.prune_before) {
    statements.push(
      db
        .delete(jobs)
        .where(
          and(
            eq(jobs.isActive, false),
            lt(jobs.lastSeenAt, payload.prune_before),
            sql`rowid IN (SELECT rowid FROM jobs WHERE is_active = 0 AND last_seen_at < ${payload.prune_before} LIMIT ${PRUNE_LIMIT})`,
          ),
        ),
    );
    pruneStatementIndex = statements.length - 1;
  }

  for (const chunk of chunkArray(payload.jobs, JOB_INSERT_CHUNK_SIZE)) {
    statements.push(
      db
        .insert(jobs)
        .values(chunk.map(toJobRow))
        .onConflictDoUpdate({
          target: jobs.id,
          setWhere: sql`excluded.content_hash != jobs.content_hash OR jobs.is_active = 0`,
          set: {
            contentHash: sql`excluded.content_hash`,
            source: sql`excluded.source`,
            externalId: sql`excluded.external_id`,
            company: sql`excluded.company`,
            companySlug: sql`excluded.company_slug`,
            title: sql`excluded.title`,
            location: sql`excluded.location`,
            workMode: sql`excluded.work_mode`,
            region: sql`excluded.region`,
            roleCategory: sql`excluded.role_category`,
            experienceLevel: sql`excluded.experience_level`,
            tagsJson: sql`excluded.tags_json`,
            tagsText: sql`excluded.tags_text`,
            salaryMin: sql`excluded.salary_min`,
            salaryMax: sql`excluded.salary_max`,
            salaryCurrency: sql`excluded.salary_currency`,
            applyUrl: sql`excluded.apply_url`,
            sourceUrl: sql`excluded.source_url`,
            descriptionSnippet: sql`excluded.description_snippet`,
            descriptionHtml: sql`excluded.description_html`,
            descriptionKey: sql`excluded.description_key`,
            postedAt: sql`excluded.posted_at`,
            lastSeenAt: sql`excluded.last_seen_at`,
            isActive: sql`excluded.is_active`,
            canonicalKey: sql`excluded.canonical_key`,
            yearsMin: sql`excluded.years_min`,
            yearsMax: sql`excluded.years_max`,
            qualityScore: sql`excluded.quality_score`,
            intelligenceJson: sql`excluded.intelligence_json`,
            geoScope: sql`excluded.geo_scope`,
            salaryUsdMax: sql`excluded.salary_usd_max`,
          },
        }),
    );
  }

  for (const chunk of chunkArray(payload.expire_ids, EXPIRE_CHUNK_SIZE)) {
    statements.push(
      db
        .update(jobs)
        .set({ isActive: false })
        .where(and(inArray(jobs.id, chunk), eq(jobs.isActive, true))),
    );
  }

  for (const sourceStat of payload.source_stats) {
    statements.push(upsertSource(db, sourceStat));
  }

  if (payload.run) {
    statements.push(
      db.insert(ingestRuns).values({
        startedAt: payload.run.started_at,
        finishedAt: payload.run.finished_at ?? null,
        status: payload.run.status,
        fetchedCount: payload.run.fetched_count,
        insertedCount: payload.run.inserted_count,
        updatedCount: payload.run.updated_count,
        expiredCount: payload.run.expired_count,
        durationMs: payload.run.duration_ms,
        notes: payload.run.notes ?? null,
      }),
    );
  }

  const batchResults: unknown[] = [];
  for (const batch of chunkArray(statements, BATCH_STATEMENT_LIMIT)) {
    const results = await db.batch(
      batch as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]],
    );
    for (const result of results) {
      batchResults.push(result);
    }
  }

  let rowsWritten = 0;
  let jobsPruned = 0;
  for (let index = 0; index < batchResults.length; index += 1) {
    const written = extractRowsWritten(batchResults[index]);
    rowsWritten += written;
    if (index === pruneStatementIndex) {
      jobsPruned = extractChanges(batchResults[index]);
    }
  }

  if (payload.facet_snapshot) {
    await saveFacetSnapshot(db, payload.facet_snapshot, appliedAt);
  } else if (payload.run) {
    await refreshFacetSnapshot(db);
  }

  return {
    jobs_upserted: payload.jobs.length,
    jobs_expired: payload.expire_ids.length,
    sources_updated: payload.source_stats.length,
    rows_written: rowsWritten,
    jobs_pruned: jobsPruned,
    run_recorded: Boolean(payload.run),
    applied_at: appliedAt,
  };
}

function extractRowsWritten(result: unknown): number {
  if (!result || typeof result !== "object") {
    return 0;
  }
  const meta = (result as { meta?: { rows_written?: unknown } }).meta;
  if (!meta || typeof meta.rows_written !== "number") {
    return 0;
  }
  return meta.rows_written;
}

function extractChanges(result: unknown): number {
  if (!result || typeof result !== "object") {
    return 0;
  }
  const meta = (result as { meta?: { changes?: unknown } }).meta;
  if (!meta || typeof meta.changes !== "number") {
    return 0;
  }
  return meta.changes;
}

function upsertSource(db: Database, sourceStat: SourceStat) {
  return db
    .insert(sources)
    .values({
      key: sourceStat.key,
      adapter: sourceStat.adapter,
      label: sourceStat.label,
      enabled: sourceStat.enabled,
      etag: sourceStat.etag ?? null,
      lastRunAt: sourceStat.last_run_at ?? null,
      lastStatus: sourceStat.last_status,
      lastError: sourceStat.last_error ?? null,
      activeCount: sourceStat.active_count,
    })
    .onConflictDoUpdate({
      target: sources.key,
      setWhere: sql`excluded.enabled != sources.enabled
        OR excluded.etag IS NOT sources.etag
        OR excluded.last_status != sources.last_status
        OR excluded.last_error IS NOT sources.last_error
        OR (CASE WHEN excluded.last_status = 'not_modified' AND excluded.active_count = 0 THEN sources.active_count ELSE excluded.active_count END) != sources.active_count`,
      set: {
        adapter: sql`excluded.adapter`,
        label: sql`excluded.label`,
        enabled: sql`excluded.enabled`,
        etag: sql`excluded.etag`,
        lastRunAt: sql`excluded.last_run_at`,
        lastStatus: sql`excluded.last_status`,
        lastError: sql`excluded.last_error`,
        activeCount: sql`CASE WHEN excluded.last_status = 'not_modified' AND excluded.active_count = 0 THEN sources.active_count ELSE excluded.active_count END`,
      },
    });
}

function toJobRow(job: IngestJob): NewJobRow {
  return {
    id: job.id,
    contentHash: job.content_hash,
    source: job.source,
    externalId: job.external_id,
    company: job.company,
    companySlug: job.company_slug,
    title: job.title,
    location: job.location,
    workMode: job.work_mode,
    region: job.region,
    roleCategory: job.role_category,
    experienceLevel: job.experience_level,
    tagsJson: JSON.stringify(job.tags),
    tagsText: job.tags.join(" "),
    salaryMin: job.salary_min ?? null,
    salaryMax: job.salary_max ?? null,
    salaryCurrency: job.salary_currency ?? null,
    applyUrl: job.apply_url,
    sourceUrl: job.source_url,
    descriptionSnippet: job.description_snippet,
    descriptionHtml: job.description_html,
    descriptionKey: job.description_key,
    postedAt: job.posted_at,
    firstSeenAt: job.first_seen_at,
    lastSeenAt: job.last_seen_at,
    isActive: job.is_active,
    canonicalKey: job.canonical_key,
    yearsMin: job.years_min ?? null,
    yearsMax: job.years_max ?? null,
    qualityScore: job.quality_score,
    intelligenceJson: job.intelligence_json,
    geoScope: extractGeoScope(job.intelligence_json),
    salaryUsdMax: computeSalaryUsdMax(
      job.salary_min,
      job.salary_max,
      job.salary_currency,
    ),
  };
}

function chunkArray<T>(items: readonly T[], size: number): T[][] {
  if (items.length === 0) {
    return [];
  }
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}
