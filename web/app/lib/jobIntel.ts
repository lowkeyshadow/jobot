import type { JobRow } from "../db/schema";

export type JobSalaryStatus = "unpaid" | "listed" | null;

export interface JobIntelExtras {
  salaryStatus: JobSalaryStatus;
  qualityFlags: string[];
}

function readIntelligenceRaw(job: JobRow): Record<string, unknown> {
  if (!job.intelligenceJson) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(job.intelligenceJson);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Ignore malformed intelligence payloads.
  }
  return {};
}

function hasSalary(job: JobRow): boolean {
  return job.salaryMin != null || job.salaryMax != null;
}

function isUnpaidFlag(value: unknown): boolean {
  if (typeof value === "string") {
    return value.trim().toLowerCase() === "unpaid";
  }
  return value === true;
}

function findUnpaidFlag(raw: Record<string, unknown>): boolean {
  const keys = ["salaryStatus", "salary_status", "unpaid", "is_unpaid"];
  for (const key of keys) {
    if (isUnpaidFlag(raw[key])) {
      return true;
    }
  }
  return false;
}

export function getJobSalaryStatus(job: JobRow): JobSalaryStatus {
  if (hasSalary(job)) {
    return "listed";
  }
  if (findUnpaidFlag(readIntelligenceRaw(job))) {
    return "unpaid";
  }
  return null;
}

export function getJobQualityFlags(job: JobRow): string[] {
  const raw = readIntelligenceRaw(job);
  const flags = new Set<string>();
  const listKeys = ["qualityFlags", "quality_flags", "flags", "signals"];
  for (const key of listKeys) {
    const value = raw[key];
    if (typeof value === "string" && value.trim()) {
      flags.add(value.trim().toLowerCase());
    } else if (Array.isArray(value)) {
      for (const entry of value) {
        if (typeof entry === "string" && entry.trim()) {
          flags.add(entry.trim().toLowerCase());
        }
      }
    }
  }
  for (const key of ["suspicious", "suspicious_fee", "unpaid"]) {
    const value = raw[key];
    if (typeof value === "string" && value.trim()) {
      flags.add(value.trim().toLowerCase());
    } else if (value === true) {
      flags.add(key);
    }
  }
  if (typeof job.qualityScore === "number" && job.qualityScore < 30) {
    flags.add("suspicious_fee");
  }
  return Array.from(flags);
}

export function getJobIntelExtras(job: JobRow): JobIntelExtras {
  return {
    salaryStatus: getJobSalaryStatus(job),
    qualityFlags: getJobQualityFlags(job),
  };
}
