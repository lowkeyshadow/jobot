import type { JobRow } from "../db/schema";

export type JobSalaryStatus = "unpaid" | "listed" | null;

export interface JobIntelExtras {
  salaryStatus: JobSalaryStatus;
  qualityFlags: string[];
}

export const NON_TECHNICAL_JOB_TAGS = new Set([
  "equity",
  "performance",
  "systems",
  "platform",
  "async",
  "visa-sponsorship",
  "early-stage",
  "founding-engineer",
  "relocation",
  "4-day-week",
  "open-source",
  "fintech",
  "devtools",
  "saas",
  "healthtech",
  "edtech",
  "ecommerce",
  "gaming",
  "robotics",
  "climate",
  "compliance",
  "b2b",
  "early-career",
  "new-grad",
  "international",
]);

export interface JobIntelligence {
  requiredSkills: string[];
  optionalSkills: string[];
  seniority: string | null;
  summary: string;
  qualitySignals: string[];
  geoScope: string | null;
  eligibleCountries: string[];
  functionalArea: string | null;
  roleConfidence: number | null;
  expConfidence: number | null;
  geoConfidence: number | null;
  raw: Record<string, unknown>;
}

function firstStringValue(
  raw: Record<string, unknown>,
  keys: readonly string[],
): string | null {
  for (const key of keys) {
    const value = raw[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return null;
}

function firstNumberValue(
  raw: Record<string, unknown>,
  keys: readonly string[],
): number | null {
  for (const key of keys) {
    const value = raw[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
    if (typeof value === "string" && value.trim()) {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
  }
  return null;
}

function toStringListPreserveCase(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") {
      continue;
    }
    const normalized = entry.trim();
    const dedupeKey = normalized.toLowerCase();
    if (normalized && !seen.has(dedupeKey)) {
      seen.add(dedupeKey);
      result.push(normalized);
    }
  }
  return result;
}

function firstStringListPreserveCase(
  raw: Record<string, unknown>,
  keys: readonly string[],
): string[] {
  for (const key of keys) {
    const list = toStringListPreserveCase(raw[key]);
    if (list.length > 0) {
      return list;
    }
  }
  return [];
}

export function toStringList(value: unknown): string[] {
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

export function safeParseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return [];
  }
}

export function parseJobIntelligence(
  job: Pick<
    JobRow,
    | "intelligenceJson"
    | "tagsJson"
    | "yearsMin"
    | "yearsMax"
    | "qualityScore"
    | "canonicalKey"
  >,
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

  const jobTags = toStringList(job.tagsJson ? safeParseJson(job.tagsJson) : []);
  const technicalJobTags = jobTags.filter(
    (tag) => !NON_TECHNICAL_JOB_TAGS.has(tag),
  );
  const filteredRequired = requiredSkills.filter(
    (tag) => !NON_TECHNICAL_JOB_TAGS.has(tag),
  );
  const filteredOptional = optionalSkills.filter(
    (tag) => !NON_TECHNICAL_JOB_TAGS.has(tag),
  );

  const seniorityValue = raw.seniority ?? raw.level ?? raw.seniorityLevel;
  const seniority =
    typeof seniorityValue === "string" && seniorityValue.trim()
      ? seniorityValue.trim().toLowerCase()
      : null;
  const summaryValue = raw.summary ?? raw.roleSummary;
  const summary = typeof summaryValue === "string" ? summaryValue.trim() : "";
  const qualitySignals = firstList(
    raw.qualitySignals,
    raw.flags,
    raw.qualityFlags,
    raw.signals,
  );

  return {
    requiredSkills: filteredRequired.length > 0 ? filteredRequired : [],
    optionalSkills:
      filteredRequired.length > 0
        ? filteredOptional
        : [...filteredOptional, ...technicalJobTags],
    seniority,
    summary,
    qualitySignals,
    geoScope: firstStringValue(raw, ["geoScope", "geo_scope", "scope"]),
    eligibleCountries: firstStringListPreserveCase(raw, [
      "eligibleCountries",
      "eligible_countries",
      "countries",
      "eligibleRegions",
      "eligible_regions",
    ]),
    functionalArea: firstStringValue(raw, [
      "functionalArea",
      "functional_area",
      "function",
      "department",
    ]),
    roleConfidence: firstNumberValue(raw, ["roleConfidence", "role_confidence"]),
    expConfidence: firstNumberValue(raw, [
      "expConfidence",
      "exp_confidence",
      "experienceConfidence",
      "experience_confidence",
    ]),
    geoConfidence: firstNumberValue(raw, ["geoConfidence", "geo_confidence"]),
    raw,
  };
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
