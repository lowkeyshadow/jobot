import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "../db/queries";
import {
  jobFeedback,
  jobs,
  type JobFeedbackRow,
} from "../db/schema";
import { normalizeSkill } from "./skillGraph";

export const JOB_FEEDBACK_SIGNALS = [
  "relevant",
  "not_relevant",
  "too_experienced",
  "too_junior",
  "wrong_tech",
  "wrong_location",
  "already_applied",
  "not_interested",
] as const;

export type JobFeedbackSignal = (typeof JOB_FEEDBACK_SIGNALS)[number];

export const NEGATIVE_FEEDBACK_SIGNALS: readonly JobFeedbackSignal[] = [
  "not_relevant",
  "too_experienced",
  "too_junior",
  "wrong_tech",
  "wrong_location",
  "already_applied",
  "not_interested",
];

export interface JobFeedbackRecord {
  userId: string;
  jobId: string;
  signal: JobFeedbackSignal;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface FeedbackJobContext {
  company?: string | null;
  companySlug?: string | null;
  title?: string | null;
  tagsJson?: string | null;
  tags?: readonly string[] | null;
  experienceLevel?: string | null;
}

export interface FeedbackProfileAdjustments {
  perJobFeedback: Record<string, JobFeedbackSignal>;
  penalizedTags: string[];
  boostedTags: string[];
  penalizedCompanies: string[];
  experienceBias: number;
  summary: string;
}

export interface FeedbackRowLike {
  jobId?: string;
  job_id?: string;
  signal: string;
  metadataJson?: string | null;
  metadata_json?: string | null;
  metadata?: unknown;
}

const MAX_JOB_IDS_PER_QUERY = 80;

const TAG_PENALTY_SIGNALS = new Set<JobFeedbackSignal>([
  "not_relevant",
  "not_interested",
  "too_junior",
  "too_experienced",
  "wrong_tech",
]);

const COMPANY_PENALTY_SIGNALS = new Set<JobFeedbackSignal>([
  "not_relevant",
  "not_interested",
  "too_junior",
  "too_experienced",
  "wrong_tech",
  "wrong_location",
  "already_applied",
]);

const FEEDBACK_SIGNAL_ALIASES: Record<string, JobFeedbackSignal> = {
  irrelevant: "not_relevant",
  wrong_experience: "too_experienced",
};

export function normalizeFeedbackSignal(
  value: unknown,
): JobFeedbackSignal | null {
  if (typeof value !== "string") {
    return null;
  }
  const raw = value.trim().toLowerCase();
  const normalized = FEEDBACK_SIGNAL_ALIASES[raw] ?? raw;
  return (JOB_FEEDBACK_SIGNALS as readonly string[]).includes(normalized)
    ? (normalized as JobFeedbackSignal)
    : null;
}

export function isJobFeedbackSignal(
  value: unknown,
): value is JobFeedbackSignal {
  return normalizeFeedbackSignal(value) !== null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJsonRecord(value: string | null | undefined): Record<string, unknown> {
  if (!value) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function normalizeMetadata(value: unknown): Record<string, unknown> {
  if (isRecord(value)) {
    return value;
  }
  if (typeof value === "string") {
    return parseJsonRecord(value);
  }
  return {};
}

function toFeedbackRecord(row: JobFeedbackRow): JobFeedbackRecord {
  return {
    userId: row.userId,
    jobId: row.jobId,
    signal:
      normalizeFeedbackSignal(row.signal) ?? (row.signal as JobFeedbackSignal),
    metadata: parseJsonRecord(row.metadataJson),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function recordJobFeedback(
  env: Env,
  userId: string,
  jobId: string,
  signal: string,
  metadata?: Record<string, unknown> | string | null,
  now: string = new Date().toISOString(),
): Promise<JobFeedbackRecord> {
  const normalizedSignal = normalizeFeedbackSignal(signal);
  if (!normalizedSignal) {
    throw new Error("invalid_feedback_signal");
  }
  const normalizedJobId = typeof jobId === "string" ? jobId.trim() : "";
  if (!normalizedJobId || normalizedJobId.length > 128) {
    throw new Error("invalid_job_id");
  }

  const db = getDb(env.DB);
  const existingRows = await db
    .select({ createdAt: jobFeedback.createdAt })
    .from(jobFeedback)
    .where(
      and(
        eq(jobFeedback.userId, userId),
        eq(jobFeedback.jobId, normalizedJobId),
      ),
    )
    .limit(1);
  const createdAt = existingRows[0]?.createdAt ?? now;
  const normalizedMetadata = normalizeMetadata(metadata ?? {});
  const metadataJson = JSON.stringify(normalizedMetadata);

  await db
    .insert(jobFeedback)
    .values({
      userId,
      jobId: normalizedJobId,
      signal: normalizedSignal,
      metadataJson,
      createdAt,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [jobFeedback.userId, jobFeedback.jobId],
      set: {
        signal: sql`excluded.signal`,
        metadataJson: sql`excluded.metadata_json`,
        updatedAt: sql`excluded.updated_at`,
      },
    });

  return {
    userId,
    jobId: normalizedJobId,
    signal: normalizedSignal,
    metadata: normalizedMetadata,
    createdAt,
    updatedAt: now,
  };
}

export async function listUserFeedback(
  env: Env,
  userId: string,
): Promise<JobFeedbackRecord[]> {
  const rows = await getDb(env.DB)
    .select()
    .from(jobFeedback)
    .where(eq(jobFeedback.userId, userId))
    .orderBy(desc(jobFeedback.updatedAt));
  return rows.map(toFeedbackRecord);
}

export async function deleteJobFeedback(
  env: Env,
  userId: string,
  jobId: string,
): Promise<boolean> {
  if (typeof jobId !== "string" || !jobId.trim()) {
    return false;
  }
  const deleted = await getDb(env.DB)
    .delete(jobFeedback)
    .where(
      and(
        eq(jobFeedback.userId, userId),
        eq(jobFeedback.jobId, jobId.trim()),
      ),
    )
    .returning({ jobId: jobFeedback.jobId });
  return deleted.length > 0;
}

export async function loadFeedbackAdjustments(
  env: Env,
  userId: string,
): Promise<FeedbackProfileAdjustments> {
  const records = await listUserFeedback(env, userId);
  if (records.length === 0) {
    return buildFeedbackProfileAdjustments([]);
  }

  const jobIds = Array.from(new Set(records.map((record) => record.jobId)));
  const jobsById = new Map<string, FeedbackJobContext>();
  for (let index = 0; index < jobIds.length; index += MAX_JOB_IDS_PER_QUERY) {
    const batch = jobIds.slice(index, index + MAX_JOB_IDS_PER_QUERY);
    const batchRows = await getDb(env.DB)
      .select({
        id: jobs.id,
        company: jobs.company,
        companySlug: jobs.companySlug,
        title: jobs.title,
        tagsJson: jobs.tagsJson,
        experienceLevel: jobs.experienceLevel,
      })
      .from(jobs)
      .where(inArray(jobs.id, batch));
    for (const row of batchRows) {
      jobsById.set(row.id, row);
    }
  }

  return buildFeedbackProfileAdjustments(records, jobsById);
}

function resolveJobContext(
  jobsById:
    | ReadonlyMap<string, FeedbackJobContext>
    | Record<string, FeedbackJobContext>
    | undefined,
  jobId: string,
): FeedbackJobContext | undefined {
  if (!jobsById) {
    return undefined;
  }
  if (jobsById instanceof Map) {
    return jobsById.get(jobId);
  }
  return (jobsById as Record<string, FeedbackJobContext>)[jobId];
}

function tagListFromContext(
  context: FeedbackJobContext | undefined,
  metadata: Record<string, unknown>,
): string[] {
  const tags: string[] = [];
  const add = (value: unknown): void => {
    if (typeof value !== "string") {
      return;
    }
    const normalized = normalizeSkill(value);
    if (normalized && !tags.includes(normalized)) {
      tags.push(normalized);
    }
  };

  if (Array.isArray(context?.tags)) {
    for (const tag of context.tags) {
      add(tag);
    }
  } else if (typeof context?.tagsJson === "string") {
    try {
      const parsed: unknown = JSON.parse(context.tagsJson);
      if (Array.isArray(parsed)) {
        for (const tag of parsed) {
          add(tag);
        }
      }
    } catch {
      // Ignore malformed job tags.
    }
  }

  if (tags.length === 0) {
    if (Array.isArray(metadata.tags)) {
      for (const tag of metadata.tags) {
        add(tag);
      }
    }
  }

  return tags;
}

function companyFromContext(
  context: FeedbackJobContext | undefined,
  metadata: Record<string, unknown>,
): string {
  if (typeof context?.company === "string" && context.company.trim()) {
    return context.company.trim().toLowerCase();
  }
  if (typeof context?.companySlug === "string" && context.companySlug.trim()) {
    return context.companySlug.trim().toLowerCase();
  }
  if (typeof metadata.company === "string" && metadata.company.trim()) {
    return metadata.company.trim().toLowerCase();
  }
  return "";
}

function readMetadata(row: FeedbackRowLike): Record<string, unknown> {
  if (row.metadata !== undefined) {
    return normalizeMetadata(row.metadata);
  }
  return parseJsonRecord(row.metadataJson ?? row.metadata_json ?? "");
}

export function buildFeedbackProfileAdjustments(
  feedbackRows: readonly FeedbackRowLike[],
  jobsById?:
    | ReadonlyMap<string, FeedbackJobContext>
    | Record<string, FeedbackJobContext>,
): FeedbackProfileAdjustments {
  const perJobFeedback: Record<string, JobFeedbackSignal> = {};
  const boostedTagCounts = new Map<string, number>();
  const penalizedTagCounts = new Map<string, number>();
  const penalizedCompanyCounts = new Map<string, number>();
  let experienceBias = 0;
  let positiveCount = 0;
  let negativeCount = 0;

  const increment = (map: Map<string, number>, key: string): void => {
    map.set(key, (map.get(key) ?? 0) + 1);
  };

  for (const row of feedbackRows) {
    const jobId =
      typeof row.jobId === "string"
        ? row.jobId
        : typeof row.job_id === "string"
          ? row.job_id
          : "";
    if (!jobId) {
      continue;
    }
    const signal = normalizeFeedbackSignal(row.signal);
    if (!signal) {
      continue;
    }
    perJobFeedback[jobId] = signal;

    const metadata = readMetadata(row);
    const context = resolveJobContext(jobsById, jobId);
    const tags = tagListFromContext(context, metadata);
    const company = companyFromContext(context, metadata);

    if (signal === "relevant") {
      positiveCount += 1;
      for (const tag of tags) {
        increment(boostedTagCounts, tag);
      }
      continue;
    }

    negativeCount += 1;
    if (TAG_PENALTY_SIGNALS.has(signal)) {
      for (const tag of tags) {
        increment(penalizedTagCounts, tag);
      }
    }
    if (COMPANY_PENALTY_SIGNALS.has(signal) && company) {
      increment(penalizedCompanyCounts, company);
    }
    if (signal === "too_junior") {
      experienceBias += 1;
    } else if (signal === "too_experienced") {
      experienceBias -= 1;
    }
  }

  const boostedTags: string[] = [];
  const penalizedTags: string[] = [];
  const allTags = new Set([
    ...boostedTagCounts.keys(),
    ...penalizedTagCounts.keys(),
  ]);
  for (const tag of allTags) {
    const boosted = boostedTagCounts.get(tag) ?? 0;
    const penalized = penalizedTagCounts.get(tag) ?? 0;
    if (boosted > penalized) {
      boostedTags.push(tag);
    } else if (penalized > boosted) {
      penalizedTags.push(tag);
    }
  }
  boostedTags.sort();
  penalizedTags.sort();

  const penalizedCompanies = Array.from(penalizedCompanyCounts.keys()).sort();
  const clampedBias = Math.max(-5, Math.min(5, experienceBias));

  const summaryParts: string[] = [];
  if (positiveCount > 0) {
    summaryParts.push(`${positiveCount} relevant`);
  }
  if (negativeCount > 0) {
    summaryParts.push(`${negativeCount} negative`);
  }
  if (boostedTags.length > 0) {
    summaryParts.push(`boosted tags: ${boostedTags.join(", ")}`);
  }
  if (penalizedTags.length > 0) {
    summaryParts.push(`penalized tags: ${penalizedTags.join(", ")}`);
  }
  if (penalizedCompanies.length > 0) {
    summaryParts.push(`muted companies: ${penalizedCompanies.join(", ")}`);
  }
  if (clampedBias !== 0) {
    summaryParts.push(
      clampedBias > 0 ? "prefers more senior roles" : "prefers more junior roles",
    );
  }
  const summary =
    summaryParts.length > 0 ? summaryParts.join(" · ") : "No feedback yet";

  return {
    perJobFeedback,
    penalizedTags,
    boostedTags,
    penalizedCompanies,
    experienceBias: clampedBias,
    summary,
  };
}
