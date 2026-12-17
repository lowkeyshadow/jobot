import { and, asc, desc, eq, inArray, lt, sql, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import * as schema from "./schema";
import { ingestRuns, jobs, sources, type JobRow, type NewJobRow } from "./schema";
import { sanitizeFtsQuery, sanitizeTagFtsQuery, combineFtsQueries } from "../lib/fts";
import {
  buildInterestFilterConditions,
  buildOrFtsQuery,
  hasConfiguredInterests,
  type UserInterests,
} from "../lib/interests";
import type {
  IngestJob,
  IngestPayload,
  JobsQueryInput,
  SourceStat,
} from "../lib/validation";

const JOB_COLUMNS_PER_ROW = 31;
const SAFE_BOUND_PARAMS = 90;
const JOB_INSERT_CHUNK_SIZE = Math.floor(SAFE_BOUND_PARAMS / JOB_COLUMNS_PER_ROW);
const EXPIRE_CHUNK_SIZE = 80;
const BATCH_STATEMENT_LIMIT = 25;
const PRUNE_LIMIT = 50;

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

export interface JobIntelligence {
  requiredSkills: string[];
  optionalSkills: string[];
  seniority: string | null;
  summary: string;
  qualitySignals: string[];
  raw: Record<string, unknown>;
}

function toStringList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") {
      continue;
    }
    const normalized = entry.trim().toLowerCase();
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      result.push(normalized);
    }
  }
  return result;
}

function firstList(...values: unknown[]): string[] {
  for (const value of values) {
    const list = toStringList(value);
    if (list.length > 0) {
      return list;
    }
  }
  return [];
}

export function parseJobIntelligence(
  job: Pick<JobRow, "intelligenceJson" | "tagsJson" | "yearsMin" | "yearsMax" | "qualityScore" | "canonicalKey">,
): JobIntelligence {
  let raw: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(job.intelligenceJson || "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      raw = parsed as Record<string, unknown>;
    }
  } catch {
    raw = {};
  }

  const requiredSkills = firstList(
    raw.requiredSkills,
    raw.reqSkills,
    raw.required_skills,
    raw.mustHaveSkills,
  );
  const optionalSkills = firstList(
    raw.optionalSkills,
    raw.optSkills,
    raw.optional_skills,
    raw.niceToHaveSkills,
    raw.preferredSkills,
  );

  const seniorityValue = raw.seniority ?? raw.level ?? raw.seniorityLevel;
  const seniority =
    typeof seniorityValue === "string" && seniorityValue.trim()
      ? seniorityValue.trim().toLowerCase()
      : null;
  const summaryValue = raw.summary ?? raw.roleSummary;
  const summary =
    typeof summaryValue === "string" ? summaryValue.trim() : "";
  const qualitySignals = firstList(
    raw.qualitySignals,
    raw.flags,
    raw.qualityFlags,
    raw.signals,
  );

  return {
    requiredSkills: requiredSkills.length > 0 ? requiredSkills : toStringList(job.tagsJson ? safeParseJson(job.tagsJson) : []),
    optionalSkills,
    seniority,
    summary,
    qualitySignals,
    raw,
  };
}

function safeParseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return [];
  }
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
  interests?: UserInterests | null;
}

const SALARY_USD_MULTIPLIER = sql.raw(
  "CASE upper(coalesce(jobs.salary_currency, 'USD')) " +
    "WHEN 'EUR' THEN 1.08 " +
    "WHEN 'GBP' THEN 1.25 " +
    "WHEN 'CHF' THEN 1.12 " +
    "WHEN 'CAD' THEN 0.72 " +
    "WHEN 'AUD' THEN 0.65 " +
    "WHEN 'SGD' THEN 0.74 " +
    "WHEN 'INR' THEN 0.012 " +
    "WHEN 'JPY' THEN 0.0067 " +
    "WHEN 'BRL' THEN 0.18 " +
    "WHEN 'MXN' THEN 0.05 " +
    "WHEN 'PLN' THEN 0.25 " +
    "WHEN 'RUB' THEN 0.01 " +
    "ELSE 1.0 END",
);

const IC_ENGINEERING_QUERY_ROLES = new Set([
  "backend",
  "frontend",
  "fullstack",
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
  return clauses.slice(0, 10).join(" OR ");
}

function requestsManagementTitle(
  q: string | undefined,
  queries: readonly string[] | undefined,
): boolean {
  const text = [q ?? "", ...(queries ?? [])].join(" ");
  return /\b(manager|management|director|vp|vice\s+president|head|lead|recruiter|talent|sales|chief|cto|ceo|founder|product)\b/i.test(
    text,
  );
}

function buildIcTitleExclusionFts(): string {
  const tokens = [
    "manager",
    "director",
    "vp",
    "head",
    "recruiter",
    "talent",
    "sales",
    "chief",
    "cto",
    "ceo",
    "founder",
  ];
  return tokens.map((token) => `title : "${token}"`).join(" OR ");
}

export function buildJobsWhereConditions(
  input: JobsQueryInput,
  options: JobsQueryOptions = {},
): { conditions: SQL[]; ftsQuery: string | undefined; isCompletelyUnfiltered: boolean } {
  const conditions: SQL[] = [eq(jobs.isActive, true)];
  let ftsQuery: string | undefined;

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
    const interestConditions = buildInterestFilterConditions(
      conditionInterests,
    );
    for (const condition of interestConditions) {
      if (condition) {
        conditions.push(condition);
      }
    }
    const combined = combineFtsQueries(
      userFtsQuery,
      tagFtsQuery,
      skillsFtsQuery,
    );
    if (combined) {
      ftsQuery = combined;
    }
  } else {
    if (input.modes && input.modes.length > 0) {
      conditions.push(inArray(jobs.workMode, input.modes));
    } else if (input.mode) {
      conditions.push(eq(jobs.workMode, input.mode));
    }
    if (input.roles && input.roles.length > 0) {
      conditions.push(inArray(jobs.roleCategory, input.roles));
    } else if (input.role) {
      conditions.push(eq(jobs.roleCategory, input.role));
    }
    if (input.regions && input.regions.length > 0) {
      conditions.push(inArray(jobs.region, input.regions));
    } else if (input.region) {
      conditions.push(eq(jobs.region, input.region));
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
    } else if (input.exp) {
      if (input.exp === "beginner") {
        conditions.push(
          inArray(jobs.experienceLevel, ["internship", "fresher"]),
        );
      } else {
        conditions.push(eq(jobs.experienceLevel, input.exp));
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
    }
    const query = buildUserSearchFtsQuery(input.q, input.queries);
    const tagQuery = sanitizeTagFtsQuery(input.tags, input.tagMode ?? "all");
    const combined = combineFtsQueries(query, tagQuery);
    if (combined) {
      ftsQuery = combined;
    }
  }

  const locationQuery = buildLocationFtsQuery(input.locations);
  if (locationQuery) {
    conditions.push(
      sql`jobs.rowid IN (SELECT rowid FROM jobs_fts WHERE jobs_fts MATCH ${locationQuery})`,
    );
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
    const exclusion = buildIcTitleExclusionFts();
    conditions.push(
      sql`jobs.rowid NOT IN (SELECT rowid FROM jobs_fts WHERE jobs_fts MATCH ${exclusion})`,
    );
  }

  if (input.sources && input.sources.length > 0) {
    conditions.push(inArray(jobs.source, input.sources));
  } else if (input.source) {
    conditions.push(eq(jobs.source, input.source));
  }
  if (input.days) {
    const cutoff = new Date(
      Date.now() - input.days * 24 * 60 * 60 * 1000,
    ).toISOString();
    conditions.push(sql`jobs.posted_at >= ${cutoff}`);
  }

  if (options.excludeHiddenForUserId) {
    conditions.push(
      sql`NOT EXISTS (SELECT 1 FROM user_job_states WHERE user_id = ${options.excludeHiddenForUserId} AND job_id = jobs.id AND state = 'hidden')`,
    );
  }

  if (!useInterests && input.excludeTags && input.excludeTags.length > 0) {
    const excludeQuery = sanitizeTagFtsQuery(input.excludeTags, "any");
    if (excludeQuery) {
      conditions.push(
        sql`jobs.rowid NOT IN (SELECT rowid FROM jobs_fts WHERE jobs_fts MATCH ${excludeQuery})`,
      );
    }
  }

  if (ftsQuery) {
    conditions.push(
      sql`jobs.rowid IN (SELECT rowid FROM jobs_fts WHERE jobs_fts MATCH ${ftsQuery})`,
    );
  }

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
    !options.excludeHiddenForUserId &&
    !useInterests &&
    (!input.excludeTags || input.excludeTags.length === 0);

  return { conditions, ftsQuery, isCompletelyUnfiltered };
}

export async function queryJobs(
  db: Database,
  input: JobsQueryInput,
  options: JobsQueryOptions = {},
): Promise<JobPage> {
  const { conditions, isCompletelyUnfiltered } = buildJobsWhereConditions(input, options);

  const where = and(...conditions);
  const offset = (input.page - 1) * input.pageSize;

  let orderByClause: SQL[];
  if (input.sort === "best_match") {
    orderByClause = [
      desc(jobs.qualityScore),
      asc(
        sql`CASE jobs.work_mode WHEN 'remote' THEN 0 WHEN 'hybrid' THEN 1 WHEN 'unknown' THEN 2 ELSE 3 END`,
      ),
      desc(jobs.postedAt),
      desc(jobs.id),
    ];
  } else if (input.sort === "newest") {
    orderByClause = [desc(jobs.postedAt), desc(jobs.id)];
  } else if (input.sort === "salary_desc") {
    orderByClause = [
      sql`CASE WHEN COALESCE(jobs.salary_max, jobs.salary_min) IS NOT NULL THEN 0 ELSE 1 END`,
      desc(sql`(COALESCE(jobs.salary_max, jobs.salary_min) * (${SALARY_USD_MULTIPLIER}))`),
      desc(jobs.postedAt),
      desc(jobs.id),
    ];
  } else {
    orderByClause = [
      asc(
        sql`CASE jobs.work_mode WHEN 'remote' THEN 0 WHEN 'hybrid' THEN 1 WHEN 'unknown' THEN 2 ELSE 3 END`,
      ),
      desc(jobs.postedAt),
      desc(jobs.id),
    ];
  }

  const rowsQuery = db
    .select()
    .from(jobs)
    .where(where)
    .orderBy(...orderByClause)
    .limit(input.pageSize)
    .offset(offset);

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

  const [rows, countRows] = await Promise.all([rowsQuery, countQuery]);

  const countRow = countRows[0] as
    | { total?: number; count?: number }
    | undefined;
  let total: number;
  if (isCompletelyUnfiltered) {
    const summedTotal = Number(countRow?.total ?? 0);
    if (summedTotal > 0) {
      total = summedTotal;
    } else if (rows.length > 0) {
      const fallbackRows = await db
        .select({ count: sql<number>`count(*)` })
        .from(jobs)
        .where(where);
      total = Number(fallbackRows[0]?.count ?? 0);
    } else {
      total = 0;
    }
  } else {
    total = Number(countRow?.count ?? 0);
  }
  const totalPages = Math.max(1, Math.ceil(total / input.pageSize));

  return {
    jobs: rows,
    page: input.page,
    pageSize: input.pageSize,
    total,
    totalPages,
    hasNext: input.page < totalPages,
    hasPrev: input.page > 1,
  };
}

export async function countJobs(
  db: Database,
  input: JobsQueryInput,
  options: JobsQueryOptions = {},
): Promise<number> {
  const { conditions, isCompletelyUnfiltered } = buildJobsWhereConditions(input, options);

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

export async function getJobFacets(db: Database): Promise<JobFacets> {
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
      .limit(25000),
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
  label: string;
  activeCount: number;
  lastStatus: string;
  lastRunAt: string | null;
}

export interface RadarTelemetry {
  lastIngestAt: string | null;
  lastIngestStatus: string | null;
  activeJobs: number;
  activeSources: number;
  totalSources: number;
  sources: RadarSourceSummary[];
}

export interface GetRadarTelemetryOptions {
  includeSources?: boolean;
  activeJobsCount?: number;
}

interface SourceAggregateRow {
  totalSources: number;
  activeSources: number;
}

export async function getRadarTelemetry(
  db: Database,
  options: GetRadarTelemetryOptions = {},
): Promise<RadarTelemetry> {
  const includeSources = options.includeSources ?? true;

  const activeJobsPromise: Promise<number> =
    typeof options.activeJobsCount === "number"
      ? Promise.resolve(options.activeJobsCount)
      : (async () => {
          const rows = await db
            .select({ count: sql<number>`count(*)` })
            .from(jobs)
            .where(eq(jobs.isActive, true));
          return Number(rows[0]?.count ?? 0);
        })();

  const sourceQuery = includeSources
    ? db
        .select({
          key: sources.key,
          label: sources.label,
          activeCount: sources.activeCount,
          lastStatus: sources.lastStatus,
          lastRunAt: sources.lastRunAt,
        })
        .from(sources)
        .orderBy(desc(sources.activeCount), sources.key)
    : db
        .select({
          totalSources: sql<number>`count(*)`,
          activeSources: sql<number>`coalesce(sum(case when ${sources.activeCount} > 0 then 1 else 0 end), 0)`,
        })
        .from(sources);

  const runQuery = db
    .select({
      startedAt: ingestRuns.startedAt,
      finishedAt: ingestRuns.finishedAt,
      status: ingestRuns.status,
    })
    .from(ingestRuns)
    .orderBy(desc(ingestRuns.startedAt))
    .limit(1);

  const [activeJobs, sourceResult, runResult] = await Promise.all([
    activeJobsPromise,
    sourceQuery,
    runQuery,
  ]);

  const lastRun = runResult[0];

  if (includeSources) {
    const sourceRows = sourceResult as unknown as RadarSourceSummary[];
    return {
      lastIngestAt: lastRun?.finishedAt ?? lastRun?.startedAt ?? null,
      lastIngestStatus: lastRun?.status ?? null,
      activeJobs,
      activeSources: sourceRows.filter((source) => source.activeCount > 0)
        .length,
      totalSources: sourceRows.length,
      sources: sourceRows,
    };
  }

  const aggregateRows = sourceResult as unknown as SourceAggregateRow[];
  const aggregate = aggregateRows[0] ?? {
    totalSources: 0,
    activeSources: 0,
  };

  return {
    lastIngestAt: lastRun?.finishedAt ?? lastRun?.startedAt ?? null,
    lastIngestStatus: lastRun?.status ?? null,
    activeJobs,
    activeSources: Number(aggregate.activeSources ?? 0),
    totalSources: Number(aggregate.totalSources ?? 0),
    sources: [],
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
        OR excluded.active_count != sources.active_count`,
      set: {
        adapter: sql`excluded.adapter`,
        label: sql`excluded.label`,
        enabled: sql`excluded.enabled`,
        etag: sql`excluded.etag`,
        lastRunAt: sql`excluded.last_run_at`,
        lastStatus: sql`excluded.last_status`,
        lastError: sql`excluded.last_error`,
        activeCount: sql`excluded.active_count`,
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
