import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import * as schema from "./schema";
import { ingestRuns, jobs, sources, type JobRow, type NewJobRow } from "./schema";
import { sanitizeFtsQuery } from "../lib/fts";
import type {
  IngestJob,
  IngestPayload,
  JobsQueryInput,
  SourceStat,
} from "../lib/validation";

const JOB_COLUMNS_PER_ROW = 25;
const MAX_BOUND_PARAMS = 100;
const JOB_INSERT_CHUNK_SIZE = Math.floor(MAX_BOUND_PARAMS / JOB_COLUMNS_PER_ROW);
const EXPIRE_CHUNK_SIZE = MAX_BOUND_PARAMS - 10;
const BATCH_STATEMENT_LIMIT = 50;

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

export async function queryJobs(
  db: Database,
  input: JobsQueryInput,
): Promise<JobPage> {
  const conditions = [eq(jobs.isActive, true)];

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
  if (input.source) {
    conditions.push(eq(jobs.source, input.source));
  }
  if (input.days) {
    const cutoff = new Date(
      Date.now() - input.days * 24 * 60 * 60 * 1000,
    ).toISOString();
    conditions.push(sql`jobs.posted_at >= ${cutoff}`);
  }
  if (input.salaryOnly) {
    conditions.push(
      sql`(jobs.salary_min IS NOT NULL OR jobs.salary_max IS NOT NULL)`,
    );
  }

  const ftsQuery = sanitizeFtsQuery([input.q ?? "", ...input.tags].join(" "));
  if (ftsQuery) {
    conditions.push(
      sql`jobs.rowid IN (SELECT rowid FROM jobs_fts WHERE jobs_fts MATCH ${ftsQuery})`,
    );
  }

  const where = and(...conditions);
  const offset = (input.page - 1) * input.pageSize;

  const [rows, countRows] = await Promise.all([
    db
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
      .offset(offset),
    db
      .select({ count: sql<number>`count(*)` })
      .from(jobs)
      .where(where),
  ]);

  const total = Number(countRows[0]?.count ?? 0);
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

export async function getRadarTelemetry(
  db: Database,
): Promise<RadarTelemetry> {
  const [activeRows, sourceRows, runRows] = await Promise.all([
    db
      .select({ count: sql<number>`count(*)` })
      .from(jobs)
      .where(eq(jobs.isActive, true)),
    db
      .select({
        key: sources.key,
        label: sources.label,
        activeCount: sources.activeCount,
        lastStatus: sources.lastStatus,
        lastRunAt: sources.lastRunAt,
      })
      .from(sources)
      .orderBy(desc(sources.activeCount), sources.key),
    db
      .select({
        startedAt: ingestRuns.startedAt,
        finishedAt: ingestRuns.finishedAt,
        status: ingestRuns.status,
      })
      .from(ingestRuns)
      .orderBy(desc(ingestRuns.startedAt))
      .limit(1),
  ]);

  const lastRun = runRows[0];

  return {
    lastIngestAt: lastRun?.finishedAt ?? lastRun?.startedAt ?? null,
    lastIngestStatus: lastRun?.status ?? null,
    activeJobs: Number(activeRows[0]?.count ?? 0),
    activeSources: sourceRows.filter((source) => source.activeCount > 0).length,
    totalSources: sourceRows.length,
    sources: sourceRows,
  };
}

export interface IngestApplyResult {
  jobs_upserted: number;
  jobs_expired: number;
  sources_updated: number;
  run_recorded: boolean;
  applied_at: string;
}

export async function applyIngestBatch(
  db: Database,
  payload: IngestPayload,
): Promise<IngestApplyResult> {
  const appliedAt = new Date().toISOString();
  const statements: BatchItem<"sqlite">[] = [];

  for (const chunk of chunkArray(payload.jobs, JOB_INSERT_CHUNK_SIZE)) {
    statements.push(
      db
        .insert(jobs)
        .values(chunk.map(toJobRow))
        .onConflictDoUpdate({
          target: jobs.id,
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

  for (const batch of chunkArray(statements, BATCH_STATEMENT_LIMIT)) {
    await db.batch(
      batch as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]],
    );
  }

  return {
    jobs_upserted: payload.jobs.length,
    jobs_expired: payload.expire_ids.length,
    sources_updated: payload.source_stats.length,
    run_recorded: Boolean(payload.run),
    applied_at: appliedAt,
  };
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
