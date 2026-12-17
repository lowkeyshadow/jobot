import { and, eq, sql } from "drizzle-orm";
import { getRadarTelemetry, getDb, queryJobs } from "../../db/queries";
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
import {
  normalizeFilters,
  STARTER_RADARS,
  type RadarFilters,
} from "../radars";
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
    sort: "remote_first",
    page,
    pageSize,
  };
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
      const filters = normalizeFilters({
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
        excludeTags: input.exclude_tags,
        tagMode: input.tag_mode,
        minSalary: input.min_salary,
        days: input.days,
        salaryOnly: input.salaryOnly,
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
      const payload = isRecord(input.interests) ? input.interests : input;
      return { interests: await saveUserInterests(env, auth.userId, payload) };
    }
    case "get_personalized_jobs": {
      requireScope(auth, "profile:read");
      const recommended = await findRecommendedJobsForUser(env, auth.userId);
      return {
        jobs: recommended.map((entry) => ({
          ...serializeJob(entry.job),
          score: entry.score,
          reasons: entry.reasons,
          is_new_discovery: entry.isNewDiscovery,
          is_new_company: entry.isNewCompany,
          is_new_since_check: entry.isNewSinceCheck,
        })),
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
      const filters = normalizeFilters(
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

      return {
        ...telemetry,
        user: {
          saved_jobs: Number(savedRows[0]?.count ?? 0),
          hidden_jobs: Number(hiddenRows[0]?.count ?? 0),
          radars: Number(radarRows[0]?.count ?? 0),
        },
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
