import { and, eq, sql } from "drizzle-orm";
import {
  getRadarTelemetry,
  getDb,
  parseJobIntelligence,
  queryJobs,
} from "../../db/queries";
import {
  jobs,
  userJobStates,
  userRadars,
  type JobRow,
} from "../../db/schema";
import {
  findRecommendedJobsForUser,
  loadUserInterests,
  loadUserSavedJobs,
  saveUserInterests,
} from "../interests";
import { applyNaturalLanguageQuery } from "../nlQuery";
import { evaluateJobGeoEligibility, type JobLike } from "../geo";
import {
  normalizeFilters,
  STARTER_RADARS,
  type RadarFilters,
} from "../radars";
import {
  analyzeResumeForJob,
  parseResumeText,
  type ParsedResume,
} from "../resumeAnalysis";
import {
  computeProfileCompleteness,
  scoreJobForCandidate,
  type CandidateProfile,
} from "../matching";
import {
  getDefaultCandidateProfile,
  listCandidateProfiles,
  upsertCandidateProfile,
} from "../profiles";
import {
  getPipelineCounts,
  listApplications,
  upsertApplication,
  type JobApplicationRecord,
} from "../pipeline";
import {
  loadFeedbackAdjustments,
  normalizeFeedbackSignal,
  recordJobFeedback,
  type JobFeedbackRecord,
} from "../feedback";
import {
  loadUserSyncState,
  setUserJobState,
  upsertUserRadar,
} from "../session";
import {
  EXPERIENCE_LEVELS,
  REGIONS,
  ROLE_CATEGORIES,
  SORT_ORDERS,
  SOURCES,
  WORK_MODES,
  parseJobsQuery,
  type JobsQueryInput,
} from "../validation";
import type { McpAuth } from "./auth";
import {
  hasScope,
  McpError,
  validateJobId,
  validateRadarId,
  type McpScope,
} from "./validation";

export interface McpToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: McpToolAnnotations;
}

export interface McpPromptArgument {
  name: string;
  description: string;
  required?: boolean;
}

export interface McpPrompt {
  name: string;
  description: string;
  arguments?: McpPromptArgument[];
}

export interface McpPromptResult {
  description: string;
  messages: Array<{
    role: "user" | "assistant";
    content: { type: "text"; text: string };
  }>;
}

const READ_ONLY: McpToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const MUTATING: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const RADAR_FILTERS_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    q: { type: "string", maxLength: 200 },
    mode: { type: "string", enum: [...WORK_MODES] },
    modes: {
      type: "array",
      maxItems: 10,
      items: { type: "string", enum: [...WORK_MODES] },
    },
    role: { type: "string", enum: [...ROLE_CATEGORIES] },
    roles: {
      type: "array",
      maxItems: 10,
      items: { type: "string", enum: [...ROLE_CATEGORIES] },
    },
    region: { type: "string", enum: [...REGIONS] },
    regions: {
      type: "array",
      maxItems: 10,
      items: { type: "string", enum: [...REGIONS] },
    },
    exp: {
      type: "string",
      enum: ["beginner", ...EXPERIENCE_LEVELS],
    },
    exps: {
      type: "array",
      maxItems: 10,
      items: { type: "string", enum: ["beginner", ...EXPERIENCE_LEVELS] },
    },
    sources: {
      type: "array",
      maxItems: 10,
      items: { type: "string", enum: [...SOURCES] },
    },
    tags: {
      type: "array",
      maxItems: 10,
      items: { type: "string", maxLength: 64 },
    },
    exclude_tags: {
      type: "array",
      maxItems: 10,
      items: { type: "string", maxLength: 64 },
    },
    tag_mode: { type: "string", enum: ["all", "any"] },
    min_salary: { type: "integer", minimum: 0, maximum: 10000000 },
    queries: {
      type: "array",
      maxItems: 10,
      items: { type: "string", maxLength: 120 },
    },
    locations: {
      type: "array",
      maxItems: 10,
      items: { type: "string", maxLength: 120 },
    },
    min_match_score: { type: "integer", minimum: 0, maximum: 100 },
    notify_new_matches: { type: "boolean" },
    last_scanned_at: { type: "string", maxLength: 64 },
    eligible_country: { type: "string", maxLength: 10 },
    geo_mode: { type: "string", enum: ["confirmed", "include_uncertain"] },
    exclude_terms: {
      type: "array",
      maxItems: 20,
      items: { type: "string", maxLength: 120 },
    },
    days: { type: "integer", enum: [1, 3, 7, 14] },
    salaryOnly: { type: "boolean" },
  },
  additionalProperties: false,
};

export const MCP_TOOLS: readonly McpTool[] = [
  {
    name: "search_jobs",
    description:
      "Search active Jobot jobs using indexed filters and full-text search. Hidden jobs are excluded for the authenticated user.",
    annotations: READ_ONLY,
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string", maxLength: 200 },
        mode: { type: "string", enum: [...WORK_MODES] },
        modes: {
          type: "array",
          maxItems: 10,
          items: { type: "string", enum: [...WORK_MODES] },
        },
        role: { type: "string", enum: [...ROLE_CATEGORIES] },
        roles: {
          type: "array",
          maxItems: 10,
          items: { type: "string", enum: [...ROLE_CATEGORIES] },
        },
        region: { type: "string", enum: [...REGIONS] },
        regions: {
          type: "array",
          maxItems: 10,
          items: { type: "string", enum: [...REGIONS] },
        },
        exp: { type: "string", enum: ["beginner", ...EXPERIENCE_LEVELS] },
        exps: {
          type: "array",
          maxItems: 10,
          items: { type: "string", enum: ["beginner", ...EXPERIENCE_LEVELS] },
        },
        sources: {
          type: "array",
          maxItems: 10,
          items: { type: "string", enum: [...SOURCES] },
        },
        tags: {
          type: "array",
          maxItems: 20,
          items: { type: "string", maxLength: 64 },
        },
        exclude_tags: {
          type: "array",
          maxItems: 20,
          items: { type: "string", maxLength: 64 },
        },
        tag_mode: { type: "string", enum: ["all", "any"] },
        min_salary: { type: "integer", minimum: 0, maximum: 10000000 },
        queries: {
          type: "array",
          maxItems: 10,
          items: { type: "string", maxLength: 120 },
        },
        locations: {
          type: "array",
          maxItems: 10,
          items: { type: "string", maxLength: 120 },
        },
        eligible_country: { type: "string", maxLength: 10 },
        geo_mode: { type: "string", enum: ["confirmed", "include_uncertain"] },
        exclude_terms: {
          type: "array",
          maxItems: 20,
          items: { type: "string", maxLength: 120 },
        },
        days: { type: "integer", enum: [1, 3, 7, 14] },
        salaryOnly: { type: "boolean" },
        sort: { type: "string", enum: [...SORT_ORDERS] },
        page: { type: "integer", minimum: 1, maximum: 100 },
        page_size: { type: "integer", minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_job_details",
    description:
      "Fetch the full details of a single active job by its Jobot job id.",
    annotations: READ_ONLY,
    inputSchema: {
      type: "object",
      properties: {
        job_id: { type: "string", minLength: 1, maxLength: 128 },
      },
      required: ["job_id"],
      additionalProperties: false,
    },
  },
  {
    name: "get_my_interests",
    description:
      "Read the authenticated user's saved interest profile used for personalized recommendations.",
    annotations: READ_ONLY,
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "update_my_interests",
    description:
      "Replace the authenticated user's interest profile (roles, work modes, regions, experience levels, skills, companies, salary preference).",
    annotations: MUTATING,
    inputSchema: {
      type: "object",
      properties: {
        interests: {
          type: "object",
          properties: {
            roles: {
              type: "array",
              maxItems: 20,
              items: { type: "string", enum: [...ROLE_CATEGORIES] },
            },
            workModes: {
              type: "array",
              maxItems: 20,
              items: { type: "string", enum: [...WORK_MODES] },
            },
            regions: {
              type: "array",
              maxItems: 20,
              items: { type: "string", enum: [...REGIONS] },
            },
            experienceLevels: {
              type: "array",
              maxItems: 20,
              items: { type: "string", enum: [...EXPERIENCE_LEVELS] },
            },
            skills: {
              type: "array",
              maxItems: 50,
              items: { type: "string", maxLength: 64 },
            },
            learningSkills: {
              type: "array",
              maxItems: 50,
              items: { type: "string", maxLength: 64 },
            },
            learning_skills: {
              type: "array",
              maxItems: 50,
              items: { type: "string", maxLength: 64 },
            },
            skillProficiencies: {
              type: "object",
              additionalProperties: {
                type: "string",
                enum: ["beginner", "familiar", "intermediate", "advanced"],
              },
            },
            skill_proficiencies: {
              type: "object",
              additionalProperties: {
                type: "string",
                enum: ["beginner", "familiar", "intermediate", "advanced"],
              },
            },
            excludedSkills: {
              type: "array",
              maxItems: 50,
              items: { type: "string", maxLength: 64 },
            },
            companies: {
              type: "array",
              maxItems: 50,
              items: { type: "string", maxLength: 256 },
            },
            salaryOnly: { type: "boolean" },
          },
          additionalProperties: false,
        },
      },
      required: ["interests"],
      additionalProperties: false,
    },
  },
  {
    name: "get_personalized_jobs",
    description:
      "Return jobs scored against the authenticated user's interests and radars. Hidden jobs are excluded.",
    annotations: READ_ONLY,
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "list_my_radars",
    description:
      "List the built-in starter radars plus the authenticated user's saved custom radars.",
    annotations: READ_ONLY,
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "run_radar",
    description:
      "Run a starter or saved radar and return its matching active jobs. Hidden jobs are excluded.",
    annotations: READ_ONLY,
    inputSchema: {
      type: "object",
      properties: {
        radar_id: { type: "string", minLength: 1, maxLength: 128 },
        page: { type: "integer", minimum: 1, maximum: 100 },
        page_size: { type: "integer", minimum: 1, maximum: 50 },
      },
      required: ["radar_id"],
      additionalProperties: false,
    },
  },
  {
    name: "save_radar",
    description:
      "Create or update a custom radar for the authenticated user.",
    annotations: MUTATING,
    inputSchema: {
      type: "object",
      properties: {
        radar_id: { type: "string", minLength: 1, maxLength: 128 },
        name: { type: "string", minLength: 1, maxLength: 80 },
        filters: RADAR_FILTERS_SCHEMA,
      },
      required: ["name", "filters"],
      additionalProperties: false,
    },
  },
  {
    name: "list_saved_jobs",
    description: "List jobs the authenticated user has saved.",
    annotations: READ_ONLY,
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "set_job_state",
    description:
      "Set a job to saved or hidden for the authenticated user, or clear the state with null/none.",
    annotations: MUTATING,
    inputSchema: {
      type: "object",
      properties: {
        job_id: { type: "string", minLength: 1, maxLength: 128 },
        state: {
          type: "string",
          enum: ["saved", "hidden", "none"],
          description:
            "Job state: 'saved', 'hidden', or 'none' to clear.",
        },
      },
      required: ["job_id", "state"],
      additionalProperties: false,
    },
  },
  {
    name: "get_radar_stats",
    description:
      "Return ingest/source telemetry plus the authenticated user's saved, hidden, and radar counts.",
    annotations: READ_ONLY,
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "discover_jobs_nl",
    description:
      "Translate a natural-language job request into indexed Jobot filters and return matching active jobs. Hidden jobs are excluded.",
    annotations: READ_ONLY,
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string", minLength: 1, maxLength: 400 },
        page: { type: "integer", minimum: 1, maximum: 100 },
        page_size: { type: "integer", minimum: 1, maximum: 50 },
      },
      required: ["q"],
      additionalProperties: false,
    },
  },
  {
    name: "list_candidate_profiles",
    description:
      "List the authenticated user's candidate profiles, including the active default profile.",
    annotations: READ_ONLY,
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "upsert_candidate_profile",
    description:
      "Create or update a candidate profile for the authenticated user.",
    annotations: MUTATING,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", maxLength: 128 },
        profile_id: { type: "string", maxLength: 128 },
        name: { type: "string", maxLength: 100 },
        target_titles: {
          type: "array",
          maxItems: 20,
          items: { type: "string", maxLength: 120 },
        },
        roles: {
          type: "array",
          maxItems: 20,
          items: { type: "string", enum: [...ROLE_CATEGORIES] },
        },
        work_modes: {
          type: "array",
          maxItems: 20,
          items: { type: "string", enum: [...WORK_MODES] },
        },
        regions: {
          type: "array",
          maxItems: 20,
          items: { type: "string", enum: [...REGIONS] },
        },
        preferred_locations: {
          type: "array",
          maxItems: 20,
          items: { type: "string", maxLength: 120 },
        },
        experience_levels: {
          type: "array",
          maxItems: 20,
          items: { type: "string", enum: [...EXPERIENCE_LEVELS] },
        },
        years_experience: { type: "number", minimum: 0, maximum: 60 },
        education_level: { type: "string", maxLength: 60 },
        degree: { type: "string", maxLength: 120 },
        graduation_year: { type: "integer", minimum: 1950, maximum: 2100 },
        skills: {
          type: "array",
          maxItems: 50,
          items: {
            anyOf: [
              { type: "string", maxLength: 64 },
              {
                type: "object",
                properties: {
                  name: { type: "string", maxLength: 64 },
                  level: {
                    type: "string",
                    enum: ["beginner", "familiar", "intermediate", "advanced"],
                  },
                  years: { type: "number", minimum: 0, maximum: 60 },
                },
                required: ["name"],
                additionalProperties: false,
              },
            ],
          },
        },
        excluded_skills: {
          type: "array",
          maxItems: 50,
          items: { type: "string", maxLength: 64 },
        },
        learning_skills: {
          type: "array",
          maxItems: 50,
          items: { type: "string", maxLength: 64 },
        },
        projects: {
          type: "array",
          maxItems: 20,
          items: { type: "object", additionalProperties: true },
        },
        experience: {
          type: "array",
          maxItems: 30,
          items: { type: "object", additionalProperties: true },
        },
        links: { type: "object", additionalProperties: true },
        resume_text: { type: "string", maxLength: 20000 },
        salary_min: { type: "integer", minimum: 0 },
        salary_currency: { type: "string", maxLength: 3 },
        salary_only: { type: "boolean" },
        work_auth: { type: "object", additionalProperties: true },
        companies: {
          type: "array",
          maxItems: 50,
          items: { type: "string", maxLength: 120 },
        },
        is_default: { type: "boolean" },
      },
      required: ["name"],
      additionalProperties: false,
    },
  },
  {
    name: "analyze_job_match",
    description:
      "Analyze how well a job matches the authenticated user's candidate profile and optionally a supplied resume.",
    annotations: READ_ONLY,
    inputSchema: {
      type: "object",
      properties: {
        job_id: { type: "string", minLength: 1, maxLength: 128 },
        profile_id: { type: "string", maxLength: 128 },
        resume_text: { type: "string", maxLength: 20000 },
      },
      required: ["job_id"],
      additionalProperties: false,
    },
  },
  {
    name: "list_pipeline",
    description:
      "List the authenticated user's job application pipeline entries and per-stage counts.",
    annotations: READ_ONLY,
    inputSchema: {
      type: "object",
      properties: {
        stage: { type: "string", maxLength: 40 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "update_pipeline_stage",
    description:
      "Create or update a job application pipeline entry for the authenticated user.",
    annotations: MUTATING,
    inputSchema: {
      type: "object",
      properties: {
        job_id: { type: "string", minLength: 1, maxLength: 128 },
        profile_id: { type: "string", maxLength: 128 },
        stage: { type: "string", maxLength: 40 },
        applied_at: { type: "string", maxLength: 64 },
        follow_up_at: { type: "string", maxLength: 64 },
        recruiter_name: { type: "string", maxLength: 120 },
        recruiter_contact: { type: "string", maxLength: 240 },
        notes: { type: "string", maxLength: 4000 },
        rejection_reason: { type: "string", maxLength: 1000 },
      },
      required: ["job_id"],
      additionalProperties: false,
    },
  },
  {
    name: "submit_job_feedback",
    description:
      "Record relevance feedback for a job to personalize future job matching.",
    annotations: MUTATING,
    inputSchema: {
      type: "object",
      properties: {
        job_id: { type: "string", minLength: 1, maxLength: 128 },
        signal: { type: "string", maxLength: 40 },
        metadata: { type: "object", additionalProperties: true },
      },
      required: ["job_id", "signal"],
      additionalProperties: false,
    },
  },
] as const;

export const MCP_PROMPTS: readonly McpPrompt[] = [
  {
    name: "find_jobs",
    description:
      "Find fresh Jobot roles that match the user's preferences using the search_jobs tool.",
    arguments: [
      {
        name: "query",
        description: "Keywords, role, or technology to search for.",
        required: true,
      },
      { name: "mode", description: "remote, hybrid, onsite, or unknown." },
      { name: "region", description: "global, us, eu, india, apac, latam, other." },
    ],
  },
  {
    name: "review_saved_jobs",
    description:
      "Review the user's saved jobs and summarize which roles fit their interests.",
    arguments: [],
  },
  {
    name: "tune_interests",
    description:
      "Update the user's interest profile from a conversation about what they want next.",
    arguments: [],
  },
];

export function getMcpPrompt(
  name: string,
  args: Record<string, unknown> = {},
): McpPromptResult | null {
  const prompt = MCP_PROMPTS.find((entry) => entry.name === name);
  if (!prompt) {
    return null;
  }

  const parts: string[] = [prompt.description];
  for (const argument of prompt.arguments ?? []) {
    const value = args[argument.name];
    if (value !== undefined && value !== null && String(value).trim()) {
      parts.push(`${argument.name}: ${String(value).trim()}`);
    }
  }

  return {
    description: prompt.description,
    messages: [
      {
        role: "user",
        content: { type: "text", text: parts.join("\n") },
      },
    ],
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function stringArg(
  args: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = args[key];
  return typeof value === "string" ? value : undefined;
}

function clampInt(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Number.parseInt(value, 10)
        : Number.NaN;
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}

function parseTags(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === "string")
      : [];
  } catch {
    return [];
  }
}

function parseFiltersJson(value: string): RadarFilters {
  try {
    return normalizeFilters(JSON.parse(value));
  } catch {
    return normalizeFilters(null);
  }
}

function serializeJob(job: JobRow): Record<string, unknown> {
  const intelligence = parseJobIntelligence(job);
  const geo = evaluateJobGeoEligibility(job as unknown as JobLike);
  const raw = intelligence.raw;
  const roleReason =
    typeof raw.roleReason === "string" && raw.roleReason.trim()
      ? raw.roleReason.trim()
      : typeof raw.role_reason === "string" && raw.role_reason.trim()
        ? raw.role_reason.trim()
        : null;
  return {
    id: job.id,
    title: job.title,
    company: job.company,
    company_slug: job.companySlug,
    location: job.location,
    work_mode: job.workMode,
    region: job.region,
    role_category: job.roleCategory,
    experience_level: job.experienceLevel,
    tags: parseTags(job.tagsJson),
    salary_min: job.salaryMin,
    salary_max: job.salaryMax,
    salary_currency: job.salaryCurrency,
    apply_url: job.applyUrl,
    source_url: job.sourceUrl,
    description_snippet: job.descriptionSnippet,
    description_html: job.descriptionHtml,
    posted_at: job.postedAt,
    first_seen_at: job.firstSeenAt,
    last_seen_at: job.lastSeenAt,
    canonical_key: job.canonicalKey,
    years_min: job.yearsMin,
    years_max: job.yearsMax,
    quality_score: job.qualityScore,
    geo_scope: intelligence.geoScope,
    eligible_countries: intelligence.eligibleCountries,
    excluded_countries: geo.excludedCountries,
    functional_area: intelligence.functionalArea,
    role_confidence: intelligence.roleConfidence,
    exp_confidence: intelligence.expConfidence,
    geo_confidence: intelligence.geoConfidence,
    geo_reason: geo.geoReason,
    role_reason: roleReason,
    required_skills: intelligence.requiredSkills,
    optional_skills: intelligence.optionalSkills,
  };
}

const NON_SKILL_WORK_MODE_TOKENS: Record<string, string> = {
  remote: "remote",
  hybrid: "hybrid",
  onsite: "onsite",
  "on-site": "onsite",
  wfh: "remote",
  "work-from-home": "remote",
  "work from home": "remote",
};

const NON_SKILL_REGION_TOKENS: Record<string, string> = {
  india: "india",
  global: "global",
  us: "us",
  usa: "us",
  "united states": "us",
  eu: "eu",
  europe: "eu",
  apac: "apac",
  latam: "latam",
};

const NON_SKILL_EXPERIENCE_TOKENS = new Set([
  "internship",
  "intern",
  "fresher",
  "entry",
  "entry-level",
  "junior",
  "senior",
]);

function normalizeInterestToken(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function isNonSkillToken(token: string): boolean {
  return (
    token in NON_SKILL_WORK_MODE_TOKENS ||
    token in NON_SKILL_REGION_TOKENS ||
    NON_SKILL_EXPERIENCE_TOKENS.has(token)
  );
}

function computeProfileWarnings(interests: {
  skills?: readonly string[];
} | null | undefined): string[] {
  const skills = (interests?.skills ?? []).map(normalizeInterestToken);
  const nonSkillTokens = skills.filter(isNonSkillToken);
  const technicalSkills = skills.filter((skill) => !isNonSkillToken(skill));
  const warnings: string[] = [];
  if (technicalSkills.length === 0) {
    warnings.push(
      "No technical skills configured: add technical skills (for example typescript, react, python) to improve personalized matching.",
    );
  }
  if (nonSkillTokens.length > 0) {
    warnings.push(
      `Non-skill tokens were normalized from skills: ${nonSkillTokens.join(", ")}. Use workModes/regions for these values instead.`,
    );
  }
  return warnings;
}

interface NormalizedInterestChange {
  token: string;
  from: "skills";
  to: "workModes" | "regions" | "removed";
  value: string | null;
}

function migrateNonSkillInterestTokens(payload: Record<string, unknown>): {
  payload: Record<string, unknown>;
  normalizedChanges: NormalizedInterestChange[];
  warnings: string[];
} {
  const rawSkills = Array.isArray(payload.skills)
    ? payload.skills.filter((entry): entry is string => typeof entry === "string")
    : [];
  if (rawSkills.length === 0) {
    return { payload, normalizedChanges: [], warnings: [] };
  }

  const retainedSkills: string[] = [];
  const workModes = Array.isArray(payload.workModes)
    ? payload.workModes
        .filter((entry): entry is string => typeof entry === "string")
        .map((entry) => entry.trim().toLowerCase())
    : [];
  const normalizedChanges: NormalizedInterestChange[] = [];
  const warnings: string[] = [];

  for (const rawSkill of rawSkills) {
    const token = normalizeInterestToken(rawSkill);
    const workMode = NON_SKILL_WORK_MODE_TOKENS[token];
    const region = NON_SKILL_REGION_TOKENS[token];
    if (workMode) {
      if (!workModes.includes(workMode)) {
        workModes.push(workMode);
      }
      normalizedChanges.push({
        token,
        from: "skills",
        to: "workModes",
        value: workMode,
      });
      warnings.push(
        `Moved non-skill token '${token}' from skills to workModes (${workMode}).`,
      );
    } else if (region || NON_SKILL_EXPERIENCE_TOKENS.has(token)) {
      normalizedChanges.push({
        token,
        from: "skills",
        to: "removed",
        value: region ?? null,
      });
      warnings.push(
        `Removed non-skill token '${token}' from skills.`,
      );
    } else {
      retainedSkills.push(rawSkill);
    }
  }

  if (normalizedChanges.length === 0) {
    return { payload, normalizedChanges, warnings };
  }

  const migrated: Record<string, unknown> = { ...payload, skills: retainedSkills };
  if (workModes.length > 0) {
    migrated.workModes = workModes;
  }
  return { payload: migrated, normalizedChanges, warnings };
}

function firstPresentValue(
  sources: Array<Record<string, unknown> | undefined>,
  keys: readonly string[],
): unknown {
  for (const source of sources) {
    if (!source) {
      continue;
    }
    for (const key of keys) {
      if (source[key] !== undefined) {
        return source[key];
      }
    }
  }
  return undefined;
}

type GeoEligibility = "eligible" | "ineligible" | "uncertain";

function normalizeGeoEligibility(
  value: unknown,
): GeoEligibility | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === "eligible") {
    return "eligible";
  }
  if (normalized === "ineligible") {
    return "ineligible";
  }
  if (
    normalized === "uncertain" ||
    normalized === "stretch" ||
    normalized === "unknown" ||
    normalized === "unconfirmed"
  ) {
    return "uncertain";
  }
  return undefined;
}

function stringArrayValue(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

function deriveGeoEligibility(args: {
  job: JobRow;
  explicit?: unknown;
  missingRequirements?: unknown;
  reasons?: readonly string[];
}): GeoEligibility {
  const explicit = normalizeGeoEligibility(args.explicit);
  if (explicit) {
    return explicit;
  }
  const missing = stringArrayValue(args.missingRequirements);
  const eligibilitySignals = [...missing, ...stringArrayValue(args.reasons)];
  if (
    eligibilitySignals.some(
      (entry) =>
        /geographic restriction/i.test(entry) ||
        /geo[^.]*ineligib/i.test(entry),
    )
  ) {
    return "ineligible";
  }
  if (
    eligibilitySignals.some((entry) =>
      /geographic eligibility unconfirmed|geo unconfirmed|geographic[^.]*unconfirm/i.test(
        entry,
      ),
    )
  ) {
    return "uncertain";
  }
  const intelligence = parseJobIntelligence(args.job);
  const geoScope = intelligence.geoScope?.trim().toLowerCase() ?? "";
  if (geoScope === "remote_unknown" || geoScope === "unknown") {
    return "uncertain";
  }
  if (
    (geoScope === "remote_country_restricted" ||
      geoScope === "country_restricted") &&
    intelligence.eligibleCountries.length === 0
  ) {
    return "uncertain";
  }
  return "eligible";
}

function extractScoreComponents(
  sources: Array<Record<string, unknown> | undefined>,
): Record<string, unknown> | undefined {
  const explicit = firstPresentValue(sources, [
    "scoreComponents",
    "score_components",
    "components",
  ]);
  if (isRecord(explicit)) {
    return explicit;
  }
  const overall = firstPresentValue(sources, [
    "overallMatch",
    "overall_match",
    "overall",
  ]);
  const skills = firstPresentValue(sources, ["skillsMatch", "skills_match"]);
  const experience = firstPresentValue(sources, [
    "experienceMatch",
    "experience_match",
  ]);
  const location = firstPresentValue(sources, [
    "locationMatch",
    "location_match",
  ]);
  const ranking = firstPresentValue(sources, [
    "rankingScore",
    "ranking_score",
  ]);
  const score = firstPresentValue(sources, ["score"]);
  if (
    overall === undefined &&
    skills === undefined &&
    experience === undefined &&
    location === undefined &&
    ranking === undefined &&
    score === undefined
  ) {
    return undefined;
  }
  const components: Record<string, unknown> = {};
  if (overall !== undefined) {
    components.overall_match = overall;
    components.overallMatch = overall;
  }
  if (skills !== undefined) {
    components.skills_match = skills;
    components.skillsMatch = skills;
  }
  if (experience !== undefined) {
    components.experience_match = experience;
    components.experienceMatch = experience;
  }
  if (location !== undefined) {
    components.location_match = location;
    components.locationMatch = location;
  }
  if (ranking !== undefined) {
    components.ranking_score = ranking;
    components.rankingScore = ranking;
  }
  if (score !== undefined) {
    components.score = score;
  }
  return components;
}

function extractIngestBudgetFields(telemetry: unknown): {
  deferredJobs: number;
  budgetExhausted: boolean;
} {
  const records: Record<string, unknown>[] = [];
  if (isRecord(telemetry)) {
    records.push(telemetry);
    if (isRecord(telemetry.lastRun)) {
      records.push(telemetry.lastRun);
      if (isRecord(telemetry.lastRun.notes)) {
        records.push(telemetry.lastRun.notes);
      }
    }
    if (isRecord(telemetry.notes)) {
      records.push(telemetry.notes);
    }
  }
  let deferredJobs: number | undefined;
  let budgetExhausted: boolean | undefined;
  for (const record of records) {
    if (deferredJobs === undefined) {
      for (const key of [
        "deferred_jobs",
        "deferredJobs",
        "deferredCount",
        "deferred_count",
        "deferred",
      ]) {
        const value = record[key];
        if (typeof value === "number" && Number.isFinite(value)) {
          deferredJobs = Math.max(0, Math.trunc(value));
          break;
        }
        if (typeof value === "string" && value.trim()) {
          const parsed = Number(value);
          if (Number.isFinite(parsed)) {
            deferredJobs = Math.max(0, Math.trunc(parsed));
            break;
          }
        }
      }
    }
    if (budgetExhausted === undefined) {
      for (const key of ["budget_exhausted", "budgetExhausted"]) {
        const value = record[key];
        if (typeof value === "boolean") {
          budgetExhausted = value;
          break;
        }
        if (typeof value === "string" && value.trim()) {
          const normalized = value.trim().toLowerCase();
          if (normalized === "true" || normalized === "1") {
            budgetExhausted = true;
            break;
          }
          if (normalized === "false" || normalized === "0") {
            budgetExhausted = false;
            break;
          }
        }
        if (typeof value === "number" && Number.isFinite(value)) {
          budgetExhausted = value !== 0;
          break;
        }
      }
    }
  }
  const noteTexts: string[] = [];
  for (const record of records) {
    if (typeof record.notes === "string") {
      noteTexts.push(record.notes);
    }
  }
  if (deferredJobs === undefined) {
    for (const text of noteTexts) {
      const match =
        text.match(/deferred\s+(\d+)\s+jobs?/i) ??
        text.match(/deferred[_-]?jobs?\D{0,4}(\d+)/i) ??
        text.match(/deferred["']?\s*[:=]\s*(\d+)/i);
      if (match) {
        deferredJobs = Number.parseInt(match[1] ?? "", 10);
        break;
      }
    }
  }
  if (budgetExhausted === undefined) {
    for (const text of noteTexts) {
      if (/budget[_\s-]*exhausted/i.test(text)) {
        budgetExhausted = true;
        break;
      }
    }
  }
  return {
    deferredJobs: deferredJobs ?? 0,
    budgetExhausted: budgetExhausted ?? false,
  };
}

function filtersToQueryInput(
  filters: RadarFilters,
  page: number,
  pageSize: number,
): JobsQueryInput {
  return {
    q: filters.q || undefined,
    mode: filters.mode || undefined,
    modes: filters.modes,
    role: filters.role || undefined,
    roles: filters.roles,
    region: filters.region || undefined,
    regions: filters.regions,
    exp: filters.exp || undefined,
    exps: filters.exps,
    sources: filters.sources,
    tags: filters.tags,
    excludeTags: filters.excludeTags ?? [],
    tagMode: filters.tagMode ?? "all",
    minSalary: filters.minSalary,
    days: filters.days ?? undefined,
    salaryOnly: filters.salaryOnly,
    queries: filters.queries,
    locations: filters.locations,
    eligibleCountry: filters.eligibleCountry,
    geoMode: filters.geoMode,
    excludeTerms: filters.excludeTerms,
    sort: "remote_first",
    page,
    pageSize,
  };
}

function normalizeRadarFiltersArgs(value: unknown): RadarFilters {
  const raw: Record<string, unknown> = isRecord(value) ? value : {};
  return normalizeFilters({
    ...raw,
    excludeTags: raw.excludeTags ?? raw.exclude_tags,
    tagMode: raw.tagMode ?? raw.tag_mode,
    minSalary: raw.minSalary ?? raw.min_salary,
    minMatchScore: raw.minMatchScore ?? raw.min_match_score,
    notifyNewMatches: raw.notifyNewMatches ?? raw.notify_new_matches,
    lastScannedAt: raw.lastScannedAt ?? raw.last_scanned_at,
    eligibleCountry: raw.eligibleCountry ?? raw.eligible_country,
    geoMode: raw.geoMode ?? raw.geo_mode,
    excludeTerms: raw.excludeTerms ?? raw.exclude_terms,
  });
}

function profileInputFromToolArgs(
  input: Record<string, unknown>,
): Record<string, unknown> {
  const raw = isRecord(input.profile) ? { ...input.profile } : { ...input };
  const aliases: Record<string, string> = {
    profile_id: "id",
    target_titles: "targetTitles",
    work_modes: "workModes",
    preferred_locations: "preferredLocations",
    experience_levels: "experienceLevels",
    years_experience: "yearsExperience",
    education_level: "educationLevel",
    graduation_year: "graduationYear",
    excluded_skills: "excludedSkills",
    learning_skills: "learningSkills",
    resume_text: "resumeText",
    salary_min: "salaryMin",
    salary_currency: "salaryCurrency",
    salary_only: "salaryOnly",
    work_auth: "workAuth",
    is_default: "isDefault",
  };
  const mapped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key === "profile") {
      continue;
    }
    mapped[aliases[key] ?? key] = value;
  }
  if (mapped.id === undefined && input.profile_id !== undefined) {
    mapped.id = input.profile_id;
  }
  return mapped;
}

function serializeApplicationForMcp(
  application: JobApplicationRecord,
): Record<string, unknown> {
  return {
    job_id: application.jobId,
    jobId: application.jobId,
    profile_id: application.profileId,
    profileId: application.profileId,
    stage: application.stage,
    applied_at: application.appliedAt,
    appliedAt: application.appliedAt,
    follow_up_at: application.followUpAt,
    followUpAt: application.followUpAt,
    recruiter_name: application.recruiterName,
    recruiterName: application.recruiterName,
    recruiter_contact: application.recruiterContact,
    recruiterContact: application.recruiterContact,
    notes: application.notes,
    rejection_reason: application.rejectionReason,
    rejectionReason: application.rejectionReason,
    job_snapshot: application.jobSnapshot,
    jobSnapshot: application.jobSnapshot,
    created_at: application.createdAt,
    createdAt: application.createdAt,
    updated_at: application.updatedAt,
    updatedAt: application.updatedAt,
  };
}

function serializeFeedbackForMcp(
  feedback: JobFeedbackRecord,
): Record<string, unknown> {
  return {
    job_id: feedback.jobId,
    jobId: feedback.jobId,
    user_id: feedback.userId,
    userId: feedback.userId,
    signal: feedback.signal,
    metadata: feedback.metadata,
    created_at: feedback.createdAt,
    createdAt: feedback.createdAt,
    updated_at: feedback.updatedAt,
    updatedAt: feedback.updatedAt,
  };
}

function applyParsedResume(
  profile: CandidateProfile,
  resumeText: string,
  parsed: ParsedResume,
): CandidateProfile {
  const next: CandidateProfile = {
    ...profile,
    resumeText,
    skills:
      parsed.skills.length > 0
        ? parsed.skills.map((name) => ({ name, level: "intermediate" }))
        : profile.skills,
    targetTitles:
      parsed.targetTitles.length > 0
        ? parsed.targetTitles
        : profile.targetTitles,
    educationLevel:
      parsed.educationLevel && parsed.educationLevel !== "unknown"
        ? parsed.educationLevel
        : profile.educationLevel,
    degree: parsed.degree || profile.degree,
    graduationYear: parsed.graduationYear ?? profile.graduationYear,
    yearsExperience:
      parsed.yearsExperience > 0
        ? parsed.yearsExperience
        : profile.yearsExperience,
    projects:
      parsed.projects.length > 0 ? parsed.projects : profile.projects,
    experience:
      parsed.internships.length > 0
        ? parsed.internships
        : profile.experience,
    links: { ...profile.links, ...parsed.links },
  };
  next.completeness = computeProfileCompleteness(next);
  return next;
}

function requireScope(auth: McpAuth, scope: McpScope): void {
  if (!hasScope(auth.scopes, scope)) {
    throw new McpError(-32003, "insufficient_scope", {
      status: 403,
      operation: "require_scope",
      resource_type: "scope",
      resource_id: scope,
    });
  }
}

export async function executeToolCall(
  name: string,
  args: unknown,
  auth: McpAuth,
  env: Env,
  ctx?: ExecutionContext,
): Promise<unknown> {
  void ctx;
  const input = isRecord(args) ? args : {};
  const db = getDb(env.DB);

  switch (name) {
    case "search_jobs": {
      requireScope(auth, "jobs:read");
      const filters = normalizeRadarFiltersArgs({
        q: stringArg(input, "q"),
        mode: input.mode,
        modes: input.modes,
        role: input.role,
        roles: input.roles,
        region: input.region,
        regions: input.regions,
        exp: input.exp,
        exps: input.exps,
        sources: input.sources,
        tags: input.tags,
        exclude_tags: input.exclude_tags ?? input.excludeTags,
        tag_mode: input.tag_mode ?? input.tagMode,
        min_salary: input.min_salary ?? input.minSalary,
        days: input.days,
        salaryOnly: input.salaryOnly,
        queries: input.queries ?? input.query,
        locations: input.locations ?? input.location,
        eligible_country: input.eligible_country ?? input.eligibleCountry,
        geo_mode: input.geo_mode ?? input.geoMode,
        exclude_terms: input.exclude_terms ?? input.excludeTerms,
      });
      const page = clampInt(input.page, 1, 1, 100);
      const pageSize = clampInt(
        input.page_size ?? input.pageSize,
        25,
        1,
        50,
      );
      const sort = typeof input.sort === "string" && SORT_ORDERS.includes(input.sort as (typeof SORT_ORDERS)[number])
        ? (input.sort as (typeof SORT_ORDERS)[number])
        : "remote_first";
      const result = await queryJobs(
        db,
        { ...filtersToQueryInput(filters, page, pageSize), sort },
        { excludeHiddenForUserId: auth.userId },
      );
      return {
        jobs: result.jobs.map(serializeJob),
        pagination: {
          page: result.page,
          page_size: result.pageSize,
          total: result.total,
          total_pages: result.totalPages,
          has_next: result.hasNext,
          has_prev: result.hasPrev,
        },
      };
    }
    case "get_job_details": {
      requireScope(auth, "jobs:read");
      const jobId = validateJobId(input.job_id ?? input.jobId);
      const rows = await db
        .select()
        .from(jobs)
        .where(and(eq(jobs.id, jobId), eq(jobs.isActive, true)))
        .limit(1);
      const job = rows[0];
      if (!job) {
        throw new McpError(-32002, "job_not_found", {
          status: 404,
          resource_type: "job",
          resource_id: jobId,
        });
      }
      return { job: serializeJob(job) };
    }
    case "get_my_interests": {
      requireScope(auth, "profile:read");
      return { interests: await loadUserInterests(env, auth.userId) };
    }
    case "update_my_interests": {
      requireScope(auth, "profile:write");
      const rawPayload = isRecord(input.interests) ? input.interests : input;
      const normalizedPayload: Record<string, unknown> = { ...rawPayload };
      if (
        normalizedPayload.learningSkills === undefined &&
        normalizedPayload.learning_skills !== undefined
      ) {
        normalizedPayload.learningSkills = normalizedPayload.learning_skills;
      }
      if (
        normalizedPayload.skillProficiencies === undefined &&
        normalizedPayload.skill_proficiencies !== undefined
      ) {
        normalizedPayload.skillProficiencies =
          normalizedPayload.skill_proficiencies;
      }
      const { payload: migratedPayload, normalizedChanges, warnings } =
        migrateNonSkillInterestTokens(normalizedPayload);
      const interests = await saveUserInterests(
        env,
        auth.userId,
        migratedPayload,
      );
      return {
        interests,
        normalized_changes: normalizedChanges,
        normalizedChanges,
        warnings,
      };
    }
    case "get_personalized_jobs": {
      requireScope(auth, "profile:read");
      const recommended = await findRecommendedJobsForUser(env, auth.userId);
      const interests = await loadUserInterests(env, auth.userId);
      const profileWarnings = computeProfileWarnings(interests);
      return {
        jobs: recommended.map((entry) => {
          const entryRecord = entry as unknown as Record<string, unknown>;
          const matchRecord = isRecord(entryRecord.match)
            ? (entryRecord.match as Record<string, unknown>)
            : undefined;
          const sources = [entryRecord, matchRecord];
          const eligibilityStatus = firstPresentValue(sources, [
            "eligibilityStatus",
            "eligibility_status",
          ]);
          const skillsMatch = firstPresentValue(sources, [
            "skillsMatch",
            "skills_match",
          ]);
          const experienceMatch = firstPresentValue(sources, [
            "experienceMatch",
            "experience_match",
          ]);
          const locationMatch = firstPresentValue(sources, [
            "locationMatch",
            "location_match",
          ]);
          const missingRequirementsRaw = firstPresentValue(sources, [
            "missingRequirements",
            "missing_requirements",
          ]);
          const missingRequirements = stringArrayValue(
            missingRequirementsRaw,
          );
          const reasons = stringArrayValue(entry.reasons);
          const geoEligibility = deriveGeoEligibility({
            job: entry.job,
            explicit: firstPresentValue(sources, [
              "geoEligibility",
              "geo_eligibility",
            ]),
            missingRequirements,
            reasons,
          });
          const eligibilityStatusValue =
            typeof eligibilityStatus === "string" && eligibilityStatus
              ? eligibilityStatus
              : geoEligibility === "ineligible"
                ? "ineligible"
                : geoEligibility === "uncertain"
                  ? "uncertain"
                  : "eligible";
          const scoreComponents = extractScoreComponents(sources);
          const normalizedScoreComponents = scoreComponents
            ? { ...scoreComponents, finalScore: entry.score }
            : undefined;
          const serializedJob = serializeJob(entry.job);
          const learningAlignedSkills = entry.learningAlignedSkills ?? [];
          const scoreBreakdown = entry.scoreBreakdown ?? null;
          const eligibilityReason = entry.eligibilityReason ?? null;
          return {
            ...serializedJob,
            score: entry.score,
            reasons,
            is_new_discovery: entry.isNewDiscovery,
            is_new_company: entry.isNewCompany,
            is_new_since_check: entry.isNewSinceCheck,
            eligibility_status: eligibilityStatusValue,
            eligibilityStatus: eligibilityStatusValue,
            eligibility_reason: eligibilityReason,
            eligibilityReason,
            geo_eligibility: geoEligibility,
            geoEligibility,
            missing_requirements: missingRequirements,
            missingRequirements,
            learning_aligned_skills: learningAlignedSkills,
            learningAlignedSkills,
            ...(scoreBreakdown
              ? {
                  score_breakdown: scoreBreakdown,
                  scoreBreakdown,
                }
              : {}),
            ...(normalizedScoreComponents
              ? {
                  score_components: normalizedScoreComponents,
                  scoreComponents: normalizedScoreComponents,
                }
              : {}),
            ...(skillsMatch !== undefined
              ? { skills_match: skillsMatch, skillsMatch }
              : {}),
            ...(experienceMatch !== undefined
              ? { experience_match: experienceMatch, experienceMatch }
              : {}),
            ...(locationMatch !== undefined
              ? { location_match: locationMatch, locationMatch }
              : {}),
          };
        }),
        profile_warnings: profileWarnings,
        profileWarnings,
      };
    }
    case "list_my_radars": {
      requireScope(auth, "profile:read");
      const state = await loadUserSyncState(env, auth.userId);
      return {
        radars: [
          ...STARTER_RADARS.map((radar) => ({
            id: radar.id,
            name: radar.name,
            filters: radar.filters,
            builtin: true,
            created_at: radar.createdAt,
          })),
          ...state.radars.map((radar) => ({
            id: radar.id,
            name: radar.name,
            filters: radar.filters,
            builtin: false,
            created_at: radar.createdAt,
          })),
        ],
      };
    }
    case "run_radar": {
      requireScope(auth, "jobs:read");
      const radarId = validateRadarId(input.radar_id ?? input.radarId);
      const starter = STARTER_RADARS.find((radar) => radar.id === radarId);
      let name: string;
      let filters: RadarFilters;
      if (starter) {
        name = starter.name;
        filters = normalizeFilters(starter.filters);
      } else {
        const rows = await db
          .select()
          .from(userRadars)
          .where(
            and(
              eq(userRadars.id, radarId),
              eq(userRadars.userId, auth.userId),
            ),
          )
          .limit(1);
        const row = rows[0];
        if (!row) {
          throw new McpError(-32002, "radar_not_found", {
            status: 404,
            resource_type: "radar",
            resource_id: radarId,
          });
        }
        name = row.name;
        filters = parseFiltersJson(row.filtersJson);
      }

      const page = clampInt(input.page, 1, 1, 100);
      const pageSize = clampInt(
        input.page_size ?? input.pageSize,
        25,
        1,
        50,
      );
      const result = await queryJobs(
        db,
        filtersToQueryInput(filters, page, pageSize),
        { excludeHiddenForUserId: auth.userId },
      );
      return {
        radar: { id: radarId, name, filters },
        jobs: result.jobs.map(serializeJob),
        pagination: {
          page: result.page,
          page_size: result.pageSize,
          total: result.total,
          total_pages: result.totalPages,
          has_next: result.hasNext,
          has_prev: result.hasPrev,
        },
      };
    }
    case "save_radar": {
      requireScope(auth, "profile:write");
      const rawId = input.radar_id ?? input.radarId ?? input.id;
      const radarId =
        rawId === undefined || rawId === null || rawId === ""
          ? crypto.randomUUID()
          : validateRadarId(rawId);
      const name =
        typeof input.name === "string" ? input.name.trim().slice(0, 80) : "";
      if (!name) {
        throw new McpError(-32602, "name is required", {
          operation: "save_radar",
          resource_type: "radar",
        });
      }
      const filters = normalizeRadarFiltersArgs(
        isRecord(input.filters) ? input.filters : input,
      );
      await upsertUserRadar(env, auth.userId, {
        id: radarId,
        name,
        filters,
        createdAt: new Date().toISOString(),
      });
      const rows = await db
        .select()
        .from(userRadars)
        .where(
          and(eq(userRadars.id, radarId), eq(userRadars.userId, auth.userId)),
        )
        .limit(1);
      const row = rows[0];
      if (!row) {
        throw new McpError(-32002, "radar_not_saved", {
          status: 409,
          resource_type: "radar",
          resource_id: radarId,
        });
      }
      return {
        radar: {
          id: row.id,
          name: row.name,
          filters: parseFiltersJson(row.filtersJson),
          builtin: false,
          created_at: row.createdAt,
        },
      };
    }
    case "list_saved_jobs": {
      requireScope(auth, "profile:read");
      const saved = await loadUserSavedJobs(env, auth.userId);
      return {
        jobs: saved.map((entry) => ({
          ...serializeJob(entry.job),
          saved_at: entry.savedAt,
        })),
      };
    }
    case "set_job_state": {
      requireScope(auth, "profile:write");
      const jobId = validateJobId(input.job_id ?? input.jobId);
      const rawState = input.state;
      let state: "saved" | "hidden" | null;
      if (rawState === "saved" || rawState === "hidden") {
        state = rawState;
      } else if (
        rawState === null ||
        rawState === undefined ||
        rawState === "none" ||
        rawState === "clear"
      ) {
        state = null;
      } else {
        throw new McpError(-32602, "invalid_job_state", {
          operation: "set_job_state",
          resource_type: "job",
          resource_id: jobId,
        });
      }
      await setUserJobState(env, auth.userId, jobId, state);
      return { job_id: jobId, state };
    }
    case "get_radar_stats": {
      requireScope(auth, "jobs:read");
      const [telemetry, savedRows, hiddenRows, radarRows] = await Promise.all([
        getRadarTelemetry(db),
        db
          .select({ count: sql<number>`count(*)` })
          .from(userJobStates)
          .where(
            and(
              eq(userJobStates.userId, auth.userId),
              eq(userJobStates.state, "saved"),
            ),
          ),
        db
          .select({ count: sql<number>`count(*)` })
          .from(userJobStates)
          .where(
            and(
              eq(userJobStates.userId, auth.userId),
              eq(userJobStates.state, "hidden"),
            ),
          ),
        db
          .select({ count: sql<number>`count(*)` })
          .from(userRadars)
          .where(eq(userRadars.userId, auth.userId)),
      ]);

      const failedSources = (telemetry.failedSources ?? []).map((source) => ({
        key: source.key,
        adapter: source.adapter,
        label: source.label,
        last_error: source.lastError ?? null,
        lastError: source.lastError ?? null,
        last_run_at: source.lastRunAt ?? null,
        lastRunAt: source.lastRunAt ?? null,
      }));
      const { deferredJobs, budgetExhausted } =
        extractIngestBudgetFields(telemetry);
      const lastCompletedIngestAt =
        telemetry.lastCompletedIngestAt ??
        telemetry.lastRun?.finishedAt ??
        telemetry.lastRun?.startedAt ??
        telemetry.lastSuccessfulIngestAt ??
        telemetry.lastIngestAt ??
        null;
      const lastRun = telemetry.lastRun
        ? {
            ...telemetry.lastRun,
            started_at: telemetry.lastRun.startedAt,
            finished_at: telemetry.lastRun.finishedAt,
            fetched_count: telemetry.lastRun.fetchedCount,
            inserted_count: telemetry.lastRun.insertedCount,
            updated_count: telemetry.lastRun.updatedCount,
            expired_count: telemetry.lastRun.expiredCount,
            duration_ms: telemetry.lastRun.durationMs,
            duplicate_count: telemetry.lastRun.duplicateCount,
            deferred_jobs: deferredJobs,
            deferredJobs,
            budget_exhausted: budgetExhausted,
            budgetExhausted,
          }
        : null;
      return {
        ...telemetry,
        healthy_sources: telemetry.healthySources ?? 0,
        failed_sources_count: telemetry.failedSourcesCount ?? 0,
        pending_sources_count: telemetry.pendingSourcesCount ?? 0,
        failed_sources: failedSources,
        last_successful_ingest_at: telemetry.lastSuccessfulIngestAt ?? null,
        last_completed_ingest_at: lastCompletedIngestAt,
        lastCompletedIngestAt,
        deferred_jobs: deferredJobs,
        deferredJobs,
        budget_exhausted: budgetExhausted,
        budgetExhausted,
        last_run: lastRun,
        user: {
          saved_jobs: Number(savedRows[0]?.count ?? 0),
          hidden_jobs: Number(hiddenRows[0]?.count ?? 0),
          radars: Number(radarRows[0]?.count ?? 0),
        },
      };
    }
    case "discover_jobs_nl": {
      requireScope(auth, "jobs:read");
      const text = stringArg(input, "q") ?? stringArg(input, "query") ?? "";
      if (!text.trim()) {
        throw new McpError(-32602, "query is required", {
          operation: "discover_jobs_nl",
          resource_type: "query",
        });
      }
      const base = parseJobsQuery(new URLSearchParams());
      const applied = applyNaturalLanguageQuery(
        { ...base, q: text.trim(), nl: true },
        text.trim(),
      );
      const page = clampInt(input.page, 1, 1, 100);
      const pageSize = clampInt(
        input.page_size ?? input.pageSize,
        25,
        1,
        50,
      );
      const result = await queryJobs(
        db,
        { ...applied.input, page, pageSize },
        { excludeHiddenForUserId: auth.userId },
      );
      return {
        jobs: result.jobs.map(serializeJob),
        pagination: {
          page: result.page,
          page_size: result.pageSize,
          total: result.total,
          total_pages: result.totalPages,
          has_next: result.hasNext,
          has_prev: result.hasPrev,
        },
        parsedQuery: applied.parsedQuery,
        parsed_query: applied.parsedQuery,
      };
    }
    case "list_candidate_profiles": {
      requireScope(auth, "profile:read");
      const profiles = await listCandidateProfiles(env, auth.userId);
      const defaultProfile = await getDefaultCandidateProfile(env, auth.userId);
      return {
        profiles,
        defaultProfile,
        default_profile: defaultProfile,
        defaultProfileId: defaultProfile.id,
        default_profile_id: defaultProfile.id,
      };
    }
    case "upsert_candidate_profile": {
      requireScope(auth, "profile:write");
      try {
        const profile = await upsertCandidateProfile(
          env,
          auth.userId,
          profileInputFromToolArgs(input),
        );
        return { profile };
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "profile_error";
        throw new McpError(
          message === "profile_limit_reached" ? -32002 : -32602,
          message,
          {
            status: message === "profile_limit_reached" ? 409 : 400,
            operation: "upsert_candidate_profile",
            resource_type: "profile",
          },
        );
      }
    }
    case "analyze_job_match": {
      requireScope(auth, "jobs:read");
      requireScope(auth, "profile:read");
      const jobId = validateJobId(input.job_id ?? input.jobId);
      const rows = await db
        .select()
        .from(jobs)
        .where(and(eq(jobs.id, jobId), eq(jobs.isActive, true)))
        .limit(1);
      const job = rows[0];
      if (!job) {
        throw new McpError(-32002, "job_not_found", {
          status: 404,
          resource_type: "job",
          resource_id: jobId,
        });
      }
      const rawProfileId = input.profile_id ?? input.profileId;
      let profile: CandidateProfile;
      if (typeof rawProfileId === "string" && rawProfileId.trim()) {
        const profiles = await listCandidateProfiles(env, auth.userId);
        const found = profiles.find((entry) => entry.id === rawProfileId.trim());
        if (!found) {
          throw new McpError(-32002, "profile_not_found", {
            status: 404,
            resource_type: "profile",
            resource_id: rawProfileId.trim().slice(0, 128),
          });
        }
        profile = found;
      } else {
        profile = await getDefaultCandidateProfile(env, auth.userId);
      }
      const resumeText = stringArg(input, "resume_text") ?? stringArg(input, "resumeText");
      let effective = profile;
      if (resumeText && resumeText.trim()) {
        const parsed = parseResumeText(resumeText);
        effective = applyParsedResume(profile, resumeText.slice(0, 20_000), parsed);
      }
      const adjustments = await loadFeedbackAdjustments(env, auth.userId);
      const analysis = analyzeResumeForJob(effective, job);
      const match = scoreJobForCandidate(job, effective, {
        feedbackAdjustments: adjustments,
      });
      const matchRecord = match as unknown as Record<string, unknown>;
      const analysisRecord = analysis as unknown as Record<string, unknown>;
      const missingRequirements = stringArrayValue(
        match.missingRequirements,
      );
      const reasons = stringArrayValue(match.reasons);
      const geoEligibility = deriveGeoEligibility({
        job,
        explicit: firstPresentValue([matchRecord, analysisRecord], [
          "geoEligibility",
          "geo_eligibility",
        ]),
        missingRequirements,
        reasons,
      });
      const scoreComponents = extractScoreComponents([
        matchRecord,
        analysisRecord,
      ]);
      const normalizedScoreComponents = scoreComponents
        ? { ...scoreComponents, finalScore: match.overallMatch }
        : undefined;
      const serializedJob = serializeJob(job);
      const eligibilityStatus = match.eligibilityStatus;
      const eligibilityReason = match.eligibilityReason;
      const learningAlignedSkills = match.learningAlignedSkills ?? [];
      const scoreBreakdown = match.scoreBreakdown ?? null;
      const enrichedMatch = {
        ...match,
        score: match.overallMatch,
        eligibility_status: eligibilityStatus,
        eligibility_reason: eligibilityReason,
        geo_eligibility: geoEligibility,
        geoEligibility,
        missing_requirements: missingRequirements,
        missingRequirements,
        learning_aligned_skills: learningAlignedSkills,
        reasons,
        ...(scoreBreakdown
          ? {
              score_breakdown: scoreBreakdown,
              scoreBreakdown,
            }
          : {}),
        ...(normalizedScoreComponents
          ? {
              score_components: normalizedScoreComponents,
              scoreComponents: normalizedScoreComponents,
            }
          : {}),
      };
      return {
        job: serializedJob,
        job_id: jobId,
        profile_id: profile.id,
        score: match.overallMatch,
        analysis,
        match: enrichedMatch,
        eligibility_status: eligibilityStatus,
        eligibilityStatus,
        eligibility_reason: eligibilityReason,
        eligibilityReason,
        geo_eligibility: geoEligibility,
        geoEligibility,
        excluded_countries: serializedJob.excluded_countries,
        missing_requirements: missingRequirements,
        missingRequirements,
        learning_aligned_skills: learningAlignedSkills,
        learningAlignedSkills,
        reasons,
        ...(scoreBreakdown
          ? {
              score_breakdown: scoreBreakdown,
              scoreBreakdown,
            }
          : {}),
        ...(normalizedScoreComponents
          ? {
              score_components: normalizedScoreComponents,
              scoreComponents: normalizedScoreComponents,
            }
          : {}),
      };
    }
    case "list_pipeline": {
      requireScope(auth, "profile:read");
      const stage =
        typeof input.stage === "string" && input.stage.trim()
          ? input.stage.trim()
          : undefined;
      const [applications, counts] = await Promise.all([
        listApplications(env, auth.userId, { stage }),
        getPipelineCounts(env, auth.userId),
      ]);
      return {
        applications: applications.map(serializeApplicationForMcp),
        counts,
      };
    }
    case "update_pipeline_stage": {
      requireScope(auth, "profile:write");
      const jobId = input.job_id ?? input.jobId;
      try {
        const application = await upsertApplication(env, auth.userId, {
          ...input,
          jobId,
          stage: input.stage,
          profileId: input.profile_id ?? input.profileId,
          appliedAt: input.applied_at ?? input.appliedAt,
          followUpAt: input.follow_up_at ?? input.followUpAt,
          recruiterName: input.recruiter_name ?? input.recruiterName,
          recruiterContact:
            input.recruiter_contact ?? input.recruiterContact,
          rejectionReason:
            input.rejection_reason ?? input.rejectionReason,
          notes: input.notes,
        });
        const counts = await getPipelineCounts(env, auth.userId);
        return {
          application: serializeApplicationForMcp(application),
          counts,
        };
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "pipeline_error";
        throw new McpError(
          message === "job_not_found" ? -32002 : -32602,
          message,
          {
            status: message === "job_not_found" ? 404 : 400,
            operation: "update_pipeline_stage",
            resource_type: "job",
            ...(typeof jobId === "string"
              ? { resource_id: jobId.slice(0, 128) }
              : {}),
          },
        );
      }
    }
    case "submit_job_feedback": {
      requireScope(auth, "profile:write");
      const jobId = validateJobId(input.job_id ?? input.jobId);
      const signal =
        typeof input.signal === "string" ? input.signal.trim() : "";
      if (!normalizeFeedbackSignal(signal)) {
        throw new McpError(-32602, "invalid_feedback_signal", {
          operation: "submit_job_feedback",
          resource_type: "job",
          resource_id: jobId,
        });
      }
      const metadata = isRecord(input.metadata) ? input.metadata : undefined;
      const feedback = await recordJobFeedback(
        env,
        auth.userId,
        jobId,
        signal,
        metadata,
      );
      const adjustments = await loadFeedbackAdjustments(env, auth.userId);
      return {
        feedback: serializeFeedbackForMcp(feedback),
        adjustments,
      };
    }
    default:
      throw new McpError(-32602, `unknown_tool:${name}`, {
        operation: "tools/call",
        resource_type: "tool",
        resource_id: name.slice(0, 128),
      });
  }
}
