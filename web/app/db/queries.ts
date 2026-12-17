import { and, asc, desc, eq, inArray, lt, sql, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import * as schema from "./schema";
import { ingestRuns, jobs, sources, type JobRow, type NewJobRow } from "./schema";
import { sanitizeFtsQuery } from "../lib/fts";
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

const JOB_COLUMNS_PER_ROW = 25;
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

export async function queryJobs(
  db: Database,
  input: JobsQueryInput,
  options: JobsQueryOptions = {},
): Promise<JobPage> {
  const conditions: SQL[] = [eq(jobs.isActive, true)];
  let ftsQuery: string | undefined;

  const interests = options.interests ?? null;
  const useInterests = Boolean(
    interests && hasConfiguredInterests(interests),
  );

  if (useInterests && interests) {
    const effective = mergeInputIntoInterests(input, interests);
    const userFtsQuery = sanitizeFtsQuery([
      input.q ?? "",
      ...input.tags,
    ].join(" "));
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
    if (userFtsQuery && skillsFtsQuery) {
      ftsQuery = `(${userFtsQuery}) AND (${skillsFtsQuery})`;
    } else if (userFtsQuery) {
      ftsQuery = userFtsQuery;
    } else if (skillsFtsQuery) {
      ftsQuery = skillsFtsQuery;
    }
  } else {
    if (input.mode) {
      conditions.push(eq(jobs.workMode, input.mode));
    }
    if (input.role) {
      conditions.push(eq(jobs.roleCategory, input.role));
    }
    if (input.region) {
      conditions.push(eq(jobs.region, input.region));
    }
    if (input.exp) {
      if (input.exp === "beginner") {
        conditions.push(
          inArray(jobs.experienceLevel, ["internship", "entry"]),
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
    const query = sanitizeFtsQuery([input.q ?? "", ...input.tags].join(" "));
    if (query) {
      ftsQuery = query;
    }
  }

  if (input.source) {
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

  if (ftsQuery) {
    conditions.push(
      sql`jobs.rowid IN (SELECT rowid FROM jobs_fts WHERE jobs_fts MATCH ${ftsQuery})`,
    );
  }

  const isCompletelyUnfiltered =
    !input.q &&
    !input.mode &&
    !input.role &&
    !input.region &&
    !input.exp &&
    input.tags.length === 0 &&
    !input.days &&
    !input.salaryOnly &&
    !input.source &&
    !options.excludeHiddenForUserId &&
    !useInterests;

  const where = and(...conditions);
  const offset = (input.page - 1) * input.pageSize;

  const rowsQuery = db
    .select()
    .from(jobs)
    .where(where)
    .orderBy(
      ...(input.sort === "newest"
        ? [desc(jobs.postedAt), desc(jobs.id)]
        : [
            asc(
              sql`CASE jobs.work_mode WHEN 'remote' THEN 0 WHEN 'hybrid' THEN 1 WHEN 'unknown' THEN 2 ELSE 3 END`,
            ),
            desc(jobs.postedAt),
            desc(jobs.id),
          ]),
    )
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

function mergeInputIntoInterests(
  input: JobsQueryInput,
  interests: UserInterests,
): UserInterests {
  const merged: UserInterests = { ...interests };
  if (input.mode) {
    merged.workModes = [input.mode];
  }
  if (input.role) {
    merged.roles = [input.role];
  }
  if (input.region) {
    merged.regions = [input.region];
  }
  if (input.exp) {
    merged.experienceLevels =
      input.exp === "beginner" ? ["internship", "entry"] : [input.exp];
  }
  merged.salaryOnly = input.salaryOnly || interests.salaryOnly;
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
