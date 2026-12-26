import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "../db/queries";
import {
  candidateProfiles,
  jobApplications,
  jobs,
  type JobApplicationRow,
} from "../db/schema";
import { isRecord } from "./apiHelpers";

export const PIPELINE_STAGES = [
  "discovered",
  "shortlisted",
  "applied",
  "assessment",
  "interviewing",
  "offer",
  "rejected",
] as const;

export type PipelineStage = (typeof PIPELINE_STAGES)[number];

export type PipelineCounts = Record<PipelineStage, number>;

export interface JobApplicationRecord {
  userId: string;
  jobId: string;
  profileId: string | null;
  stage: PipelineStage;
  appliedAt: string | null;
  followUpAt: string | null;
  recruiterName: string;
  recruiterContact: string;
  notes: string;
  rejectionReason: string;
  jobSnapshot: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface UpsertApplicationInput {
  jobId?: unknown;
  job_id?: unknown;
  profileId?: unknown;
  profile_id?: unknown;
  stage?: unknown;
  appliedAt?: unknown;
  applied_at?: unknown;
  followUpAt?: unknown;
  follow_up_at?: unknown;
  recruiterName?: unknown;
  recruiter_name?: unknown;
  recruiterContact?: unknown;
  recruiter_contact?: unknown;
  notes?: unknown;
  rejectionReason?: unknown;
  rejection_reason?: unknown;
  [key: string]: unknown;
}

const STAGE_SET = new Set<string>(PIPELINE_STAGES);
const APPLIED_OR_LATER = new Set<PipelineStage>([
  "applied",
  "assessment",
  "interviewing",
  "offer",
]);

function parseJsonObject(value: string | null | undefined): Record<string, unknown> {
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

function parseJsonArray(value: string | null | undefined): unknown[] {
  if (!value) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function cleanString(value: unknown, maxLength: number): string {
  if (typeof value !== "string") {
    return "";
  }
  return Array.from(value, (char) => {
    const code = char.charCodeAt(0);
    return code <= 0x1f || code === 0x7f ? " " : char;
  })
    .join("")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function normalizeStage(value: unknown): PipelineStage | null {
  if (typeof value !== "string") {
    return null;
  }
  const normalized = value.trim().toLowerCase();
  return STAGE_SET.has(normalized) ? (normalized as PipelineStage) : null;
}

export function isPipelineStage(value: unknown): value is PipelineStage {
  return normalizeStage(value) !== null;
}

function cleanNullableTimestamp(value: unknown): string | null {
  if (value === null || value === "") {
    return null;
  }
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim().slice(0, 64);
  if (!trimmed) {
    return null;
  }
  return Number.isNaN(Date.parse(trimmed)) ? null : trimmed;
}

function hasProvided(record: Record<string, unknown>, keys: string[]): boolean {
  return keys.some(
    (key) =>
      Object.prototype.hasOwnProperty.call(record, key) &&
      record[key] !== undefined,
  );
}

function pickValue(
  record: Record<string, unknown>,
  keys: string[],
): unknown {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(record, key) && record[key] !== undefined) {
      return record[key];
    }
  }
  return undefined;
}

function rowToApplication(row: JobApplicationRow): JobApplicationRecord {
  const stage = normalizeStage(row.stage) ?? "shortlisted";
  return {
    userId: row.userId,
    jobId: row.jobId,
    profileId: row.profileId,
    stage,
    appliedAt: row.appliedAt,
    followUpAt: row.followUpAt,
    recruiterName: row.recruiterName,
    recruiterContact: row.recruiterContact,
    notes: row.notes,
    rejectionReason: row.rejectionReason,
    jobSnapshot: parseJsonObject(row.jobSnapshotJson),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function buildJobSnapshot(
  job: Awaited<ReturnType<typeof loadJob>>,
): Record<string, unknown> {
  if (!job) {
    return {};
  }
  return {
    id: job.id,
    title: job.title,
    company: job.company,
    companySlug: job.companySlug,
    location: job.location,
    workMode: job.workMode,
    region: job.region,
    roleCategory: job.roleCategory,
    experienceLevel: job.experienceLevel,
    tags: parseJsonArray(job.tagsJson),
    salaryMin: job.salaryMin,
    salaryMax: job.salaryMax,
    salaryCurrency: job.salaryCurrency,
    applyUrl: job.applyUrl,
    sourceUrl: job.sourceUrl,
    postedAt: job.postedAt,
    firstSeenAt: job.firstSeenAt,
  };
}

async function loadJob(env: Env, jobId: string) {
  const rows = await getDb(env.DB)
    .select({
      id: jobs.id,
      title: jobs.title,
      company: jobs.company,
      companySlug: jobs.companySlug,
      location: jobs.location,
      workMode: jobs.workMode,
      region: jobs.region,
      roleCategory: jobs.roleCategory,
      experienceLevel: jobs.experienceLevel,
      tagsJson: jobs.tagsJson,
      salaryMin: jobs.salaryMin,
      salaryMax: jobs.salaryMax,
      salaryCurrency: jobs.salaryCurrency,
      applyUrl: jobs.applyUrl,
      sourceUrl: jobs.sourceUrl,
      postedAt: jobs.postedAt,
      firstSeenAt: jobs.firstSeenAt,
    })
    .from(jobs)
    .where(eq(jobs.id, jobId))
    .limit(1);
  return rows[0] ?? null;
}

export async function listApplications(
  env: Env,
  userId: string,
  options: { stage?: string } = {},
): Promise<JobApplicationRecord[]> {
  const conditions = [eq(jobApplications.userId, userId)];
  if (options.stage) {
    const stage = normalizeStage(options.stage);
    if (!stage) {
      return [];
    }
    conditions.push(eq(jobApplications.stage, stage));
  }
  const rows = await getDb(env.DB)
    .select()
    .from(jobApplications)
    .where(and(...conditions))
    .orderBy(desc(jobApplications.updatedAt));
  return rows.map(rowToApplication);
}

export async function getPipelineCounts(
  env: Env,
  userId: string,
): Promise<PipelineCounts> {
  const rows = await getDb(env.DB)
    .select({
      stage: jobApplications.stage,
      count: sql<number>`count(*)`,
    })
    .from(jobApplications)
    .where(eq(jobApplications.userId, userId))
    .groupBy(jobApplications.stage);

  const counts: PipelineCounts = {
    discovered: 0,
    shortlisted: 0,
    applied: 0,
    assessment: 0,
    interviewing: 0,
    offer: 0,
    rejected: 0,
  };
  for (const row of rows) {
    const stage = normalizeStage(row.stage);
    if (stage) {
      counts[stage] = Number(row.count ?? 0);
    }
  }
  return counts;
}

export async function upsertApplication(
  env: Env,
  userId: string,
  input: UpsertApplicationInput,
  now: string = new Date().toISOString(),
): Promise<JobApplicationRecord> {
  const record: Record<string, unknown> = isRecord(input) ? input : {};
  const rawJobId = pickValue(record, ["jobId", "job_id"]);
  const jobId = typeof rawJobId === "string" ? rawJobId.trim().slice(0, 128) : "";
  if (!jobId) {
    throw new Error("invalid_job_id");
  }

  const db = getDb(env.DB);
  const existingRows = await db
    .select()
    .from(jobApplications)
    .where(
      and(
        eq(jobApplications.userId, userId),
        eq(jobApplications.jobId, jobId),
      ),
    )
    .limit(1);
  const existing = existingRows[0];

  const job = await loadJob(env, jobId);
  if (!job) {
    throw new Error("job_not_found");
  }

  let stage: PipelineStage = existing
    ? normalizeStage(existing.stage) ?? "shortlisted"
    : "shortlisted";
  if (hasProvided(record, ["stage"])) {
    const parsedStage = normalizeStage(record.stage);
    if (!parsedStage) {
      throw new Error("invalid_pipeline_stage");
    }
    stage = parsedStage;
  } else if (existing && !normalizeStage(existing.stage)) {
    stage = "shortlisted";
  }

  let profileId: string | null = existing?.profileId ?? null;
  if (hasProvided(record, ["profileId", "profile_id"])) {
    const rawProfile = pickValue(record, ["profileId", "profile_id"]);
    profileId =
      typeof rawProfile === "string" && rawProfile.trim()
        ? rawProfile.trim().slice(0, 128)
        : null;
    if (profileId) {
      const owned = await db
        .select({ id: candidateProfiles.id })
        .from(candidateProfiles)
        .where(
          and(
            eq(candidateProfiles.id, profileId),
            eq(candidateProfiles.userId, userId),
          ),
        )
        .limit(1);
      if (!owned[0]) {
        throw new Error("profile_not_found");
      }
    }
  }

  let appliedAt: string | null = existing?.appliedAt ?? null;
  if (hasProvided(record, ["appliedAt", "applied_at"])) {
    appliedAt = cleanNullableTimestamp(pickValue(record, ["appliedAt", "applied_at"]));
  } else if (!appliedAt && APPLIED_OR_LATER.has(stage)) {
    appliedAt = now;
  }

  let followUpAt: string | null = existing?.followUpAt ?? null;
  if (hasProvided(record, ["followUpAt", "follow_up_at"])) {
    followUpAt = cleanNullableTimestamp(
      pickValue(record, ["followUpAt", "follow_up_at"]),
    );
  }

  const recruiterName = hasProvided(record, ["recruiterName", "recruiter_name"])
    ? cleanString(
        pickValue(record, ["recruiterName", "recruiter_name"]),
        120,
      )
    : existing?.recruiterName ?? "";
  const recruiterContact = hasProvided(record, [
    "recruiterContact",
    "recruiter_contact",
  ])
    ? cleanString(
        pickValue(record, ["recruiterContact", "recruiter_contact"]),
        240,
      )
    : existing?.recruiterContact ?? "";
  const notes = hasProvided(record, ["notes"])
    ? cleanString(record.notes, 4000)
    : existing?.notes ?? "";
  const rejectionReason = hasProvided(record, [
    "rejectionReason",
    "rejection_reason",
  ])
    ? cleanString(
        pickValue(record, ["rejectionReason", "rejection_reason"]),
        1000,
      )
    : existing?.rejectionReason ?? "";

  const jobSnapshotJson = JSON.stringify(buildJobSnapshot(job));
  const createdAt = existing?.createdAt ?? now;
  const values = {
    userId,
    jobId,
    profileId,
    stage,
    appliedAt,
    followUpAt,
    recruiterName,
    recruiterContact,
    notes,
    rejectionReason,
    jobSnapshotJson,
    createdAt,
    updatedAt: now,
  };

  await db
    .insert(jobApplications)
    .values(values)
    .onConflictDoUpdate({
      target: [jobApplications.userId, jobApplications.jobId],
      set: {
        profileId: values.profileId,
        stage: values.stage,
        appliedAt: values.appliedAt,
        followUpAt: values.followUpAt,
        recruiterName: values.recruiterName,
        recruiterContact: values.recruiterContact,
        notes: values.notes,
        rejectionReason: values.rejectionReason,
        jobSnapshotJson: values.jobSnapshotJson,
        updatedAt: values.updatedAt,
      },
    });

  return rowToApplication({
    ...values,
    updatedAt: now,
  });
}

export async function updateApplicationStage(
  env: Env,
  userId: string,
  jobId: string,
  stage: string,
  now: string = new Date().toISOString(),
): Promise<JobApplicationRecord> {
  return upsertApplication(env, userId, { jobId, stage }, now);
}

export async function deleteApplication(
  env: Env,
  userId: string,
  jobId: string,
): Promise<boolean> {
  if (typeof jobId !== "string" || !jobId.trim()) {
    return false;
  }
  const deleted = await getDb(env.DB)
    .delete(jobApplications)
    .where(
      and(
        eq(jobApplications.userId, userId),
        eq(jobApplications.jobId, jobId.trim()),
      ),
    )
    .returning({ jobId: jobApplications.jobId });
  return deleted.length > 0;
}
