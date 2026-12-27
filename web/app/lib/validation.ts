import { z } from "zod";
import { safeHttpUrl } from "./format";
import { normalizeTagAlias } from "./tagTaxonomy";

export const WORK_MODES = ["remote", "hybrid", "onsite", "unknown"] as const;
export const REGIONS = ["global", "us", "eu", "india", "apac", "latam", "other"] as const;
export const ROLE_CATEGORIES = [
  "backend",
  "frontend",
  "fullstack",
  "swe",
  "mobile",
  "devops",
  "ai_ml",
  "security",
  "data",
  "product",
  "other",
  "uncertain",
] as const;
export const EXPERIENCE_LEVELS = [
  "internship",
  "fresher",
  "entry",
  "junior_mid",
  "mid",
  "senior",
  "unspecified",
] as const;
export const SOURCE_STATUSES = ["ok", "not_modified", "error", "pending"] as const;
export const RUN_STATUSES = ["ok", "partial", "error"] as const;
export const FRESHNESS_DAYS = [1, 3, 7, 14] as const;
export const SOURCES = [
  "greenhouse",
  "lever",
  "ashby",
  "smartrecruiters",
  "workable",
  "rippling",
  "recruitee",
  "arbeitnow",
  "jobicy",
  "remoteok",
  "wwr",
  "remotive",
  "himalayas",
  "workingnomads",
  "simplify_newgrad",
  "simplify_internships",
  "speedyapply",
  "vanshb",
  "cryptocurrencyjobs",
  "cryptojobslist",
  "yc",
  "hn",
  "japandev",
  "web3career",
] as const;
export type Source = (typeof SOURCES)[number];

export const SOURCE_TIERS = {
  startups: ["yc", "hn", "vanshb", "speedyapply"],
  ats: ["greenhouse", "lever", "ashby", "smartrecruiters", "workable", "rippling", "recruitee"],
  remote_boards: ["arbeitnow", "jobicy", "remoteok", "wwr", "remotive", "himalayas", "workingnomads"],
  early_career: ["simplify_newgrad", "simplify_internships"],
  web3: ["cryptocurrencyjobs", "cryptojobslist", "web3career"],
} as const;

export type SourceTier = keyof typeof SOURCE_TIERS;

export const EXP_FILTERS = ["beginner", ...EXPERIENCE_LEVELS] as const;
export type ExperienceFilter = (typeof EXP_FILTERS)[number];

export const SORT_ORDERS = [
  "remote_first",
  "best_match",
  "newest",
  "salary_desc",
] as const;
export type SortOrder = (typeof SORT_ORDERS)[number];

const isoDateTime = z
  .string()
  .min(1)
  .max(64)
  .refine((value) => !Number.isNaN(Date.parse(value)), {
    message: "Expected an ISO-8601 timestamp",
  });

const salary = z.number().int().min(0).max(100_000_000);

export const ingestJobSchema = z
  .object({
    id: z.string().min(1).max(64),
    content_hash: z.string().min(1).max(128),
    source: z.string().min(1).max(64),
    external_id: z.string().max(256).default(""),
    company: z.string().min(1).max(256),
    company_slug: z.string().max(256).default(""),
    title: z.string().min(1).max(512),
    location: z.string().max(256).default("Remote"),
    work_mode: z.enum(WORK_MODES).default("unknown"),
    region: z.enum(REGIONS).default("global"),
    role_category: z.enum(ROLE_CATEGORIES).default("other"),
    experience_level: z.enum(EXPERIENCE_LEVELS).default("unspecified"),
    tags: z
      .array(z.string().trim().min(1).max(64))
      .max(64)
      .default([])
      .transform((tags) => Array.from(new Set(tags.map((tag) => tag.toLowerCase())))),
    salary_min: salary.nullable().optional(),
    salary_max: salary.nullable().optional(),
    salary_currency: z.string().max(8).nullable().optional(),
    apply_url: z
      .string()
      .url()
      .max(2048)
      .refine((value) => safeHttpUrl(value) !== null, {
        message: "apply_url must use http or https scheme",
      }),
    source_url: z
      .string()
      .max(2048)
      .default("")
      .refine((value) => value === "" || safeHttpUrl(value) !== null, {
        message: "source_url must use http or https scheme when provided",
      }),
    description_snippet: z.string().max(360).default(""),
    description_html: z.string().max(20_000).default(""),
    description_key: z.string().max(512).default(""),
    posted_at: isoDateTime,
    first_seen_at: isoDateTime,
    last_seen_at: isoDateTime,
    is_active: z
      .union([z.boolean(), z.number().transform((value) => value !== 0)])
      .default(true),
    canonical_key: z.string().max(512).default(""),
    years_min: z.number().int().min(0).max(80).nullable().optional(),
    years_max: z.number().int().min(0).max(80).nullable().optional(),
    quality_score: z.number().int().min(0).max(100).default(70),
    intelligence_json: z
      .union([z.string().max(20_000), z.record(z.string(), z.unknown())])
      .default("{}")
      .refine(
        (value) => {
          if (typeof value === "string") {
            return value.length <= 20_000;
          }
          try {
            return JSON.stringify(value).length <= 20_000;
          } catch {
            return false;
          }
        },
        { message: "intelligence_json exceeds 20000 characters" },
      )
      .transform((value) =>
        typeof value === "string" ? value : JSON.stringify(value),
      ),
  })
  .refine(
    (job) =>
      job.salary_min == null ||
      job.salary_max == null ||
      job.salary_min <= job.salary_max,
    { message: "salary_min must be <= salary_max", path: ["salary_max"] },
  )
  .refine(
    (job) =>
      job.years_min == null ||
      job.years_max == null ||
      job.years_min <= job.years_max,
    { message: "years_min must be <= years_max", path: ["years_max"] },
  );

export const sourceStatSchema = z.object({
  key: z.string().min(1).max(128),
  adapter: z.string().min(1).max(64),
  label: z.string().min(1).max(256),
  enabled: z.boolean().default(true),
  etag: z.string().max(1024).nullable().optional(),
  last_run_at: isoDateTime.nullable().optional(),
  last_status: z.enum(SOURCE_STATUSES).default("pending"),
  last_error: z.string().max(2000).nullable().optional(),
  active_count: z.number().int().min(0).default(0),
});

export const ingestRunSchema = z.object({
  started_at: isoDateTime,
  finished_at: isoDateTime.nullable().optional(),
  status: z.enum(RUN_STATUSES).default("ok"),
  fetched_count: z.number().int().min(0).default(0),
  inserted_count: z.number().int().min(0).default(0),
  updated_count: z.number().int().min(0).default(0),
  expired_count: z.number().int().min(0).default(0),
  duration_ms: z.number().int().min(0).default(0),
  notes: z.string().max(2000).nullable().optional(),
});

const facetBucketEntrySchema = z.object({
  value: z.string().min(1).max(64),
  count: z.number().int().min(0),
});
const facetBucketSchema = z.array(facetBucketEntrySchema).max(100);
const facetTopTagsSchema = z.array(z.string().trim().min(1).max(64)).max(100);
const facetTagCountsSchema = z
  .record(z.string(), z.number().int().min(0))
  .refine((tagCounts) => Object.keys(tagCounts).length <= 1000, {
    message: "tagCounts supports at most 1000 keys",
  });

export const facetSnapshotSchema = z.object({
  totalActive: z.number().int().min(0),
  workModes: facetBucketSchema,
  roleCategories: facetBucketSchema,
  regions: facetBucketSchema,
  experienceLevels: facetBucketSchema,
  sources: facetBucketSchema,
  topTags: facetTopTagsSchema,
  tagCounts: facetTagCountsSchema,
});

export type FacetSnapshot = z.infer<typeof facetSnapshotSchema>;

export const ingestPayloadSchema = z.object({
  jobs: z.array(ingestJobSchema).max(500).default([]),
  expire_ids: z.array(z.string().min(1).max(64)).max(5000).default([]),
  source_stats: z.array(sourceStatSchema).max(200).default([]),
  prune_before: isoDateTime.optional(),
  run: ingestRunSchema.optional(),
  facet_snapshot: facetSnapshotSchema.optional(),
});

export type IngestJob = z.infer<typeof ingestJobSchema>;
export type SourceStat = z.infer<typeof sourceStatSchema>;
export type IngestRun = z.infer<typeof ingestRunSchema>;
export type IngestPayload = z.infer<typeof ingestPayloadSchema>;

export const jobsQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  mode: z.enum(WORK_MODES).optional(),
  role: z.enum(ROLE_CATEGORIES).optional(),
  region: z.enum(REGIONS).optional(),
  exp: z.enum(EXP_FILTERS).optional(),
  source: z.enum(SOURCES).optional(),
  tags: z.string().max(500).default(""),
  sort: z.enum(SORT_ORDERS).default("remote_first"),
  days: z.coerce
    .number()
    .int()
    .refine((value) => (FRESHNESS_DAYS as readonly number[]).includes(value), {
      message: "days must be 1, 3, 7, or 14",
    })
    .optional(),
  salary: z.enum(["0", "1", "true", "false"]).optional(),
  interests: z.enum(["0", "1", "true", "false"]).optional(),
  page: z.coerce.number().int().min(1).max(50).default(1),
  page_size: z.coerce.number().int().min(1).max(50).default(25),
});

export type WorkMode = (typeof WORK_MODES)[number];
export type Region = (typeof REGIONS)[number];
export type RoleCategory = (typeof ROLE_CATEGORIES)[number];
export type ExperienceLevel = (typeof EXPERIENCE_LEVELS)[number];
export type FreshnessDays = (typeof FRESHNESS_DAYS)[number];
export type GeoMode = "confirmed" | "include_uncertain";

export interface JobsQueryInput {
  q?: string;
  mode?: WorkMode;
  modes?: WorkMode[];
  role?: RoleCategory;
  roles?: RoleCategory[];
  region?: Region;
  regions?: Region[];
  exp?: ExperienceFilter;
  exps?: ExperienceFilter[];
  source?: Source;
  sources?: Source[];
  tags: string[];
  excludeTags?: string[];
  tagMode?: "all" | "any";
  days?: FreshnessDays;
  salaryOnly: boolean;
  interests?: boolean;
  minSalary?: number;
  sort: SortOrder;
  page: number;
  pageSize: number;
  queries?: string[];
  locations?: string[];
  nl?: boolean;
  scored?: boolean;
  eligibleCountry?: string;
  geoMode?: GeoMode;
  excludeTerms?: string[];
}

function clampInt(
  value: string | null,
  fallback: number,
  min: number,
  max: number,
): number {
  if (!value) {
    return fallback;
  }
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, parsed));
}

function parseMultiEnum<T extends string>(
  _value: string | null,
  allowed: readonly T[],
  singleKey: string,
  multiKey: string,
  params: URLSearchParams,
): { single: T | undefined; multi: T[] | undefined } {
  const raw = params.get(multiKey) ?? params.get(singleKey);
  if (!raw) {
    return { single: undefined, multi: undefined };
  }
  const multi = Array.from(
    new Set(
      raw
        .split(",")
        .map((v) => v.trim().toLowerCase())
        .filter((v): v is T => (allowed as readonly string[]).includes(v)),
    ),
  );
  if (multi.length === 0) {
    return { single: undefined, multi: undefined };
  }
  return {
    single: multi.length === 1 ? multi[0] : undefined,
    multi,
  };
}

function parseFreeTextList(value: string | null): string[] {
  if (!value) {
    return [];
  }
  const result: string[] = [];
  for (const entry of value.split(",")) {
    const trimmed = entry.trim().slice(0, 120);
    if (
      trimmed &&
      !result.some((existing) => existing.toLowerCase() === trimmed.toLowerCase())
    ) {
      result.push(trimmed);
    }
    if (result.length >= 10) {
      break;
    }
  }
  return result;
}

function parseTags(value: string | null): string[] {
  if (!value) {
    return [];
  }
  return Array.from(
    new Set(
      value
        .split(",")
        .map((tag) => normalizeTagAlias(tag))
        .filter((tag) => /^[\p{L}\p{N}_+#.-]{1,64}$/u.test(tag)),
    ),
  ).slice(0, 20);
}

function parseExcludeTags(value: string | null): string[] | undefined {
  if (!value) {
    return undefined;
  }
  const parsed = Array.from(
    new Set(
      value
        .split(",")
        .map((tag) => normalizeTagAlias(tag))
        .filter((tag) => /^[\p{L}\p{N}_+#.-]{1,64}$/u.test(tag)),
    ),
  ).slice(0, 20);
  return parsed.length > 0 ? parsed : undefined;
}

function parseTagMode(value: string | null): "all" | "any" | undefined {
  if (!value) {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  return normalized === "any" ? "any" : "all";
}

function parseMinSalary(value: string | null): number | undefined {
  if (!value) {
    return undefined;
  }
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 10_000_000) {
    return undefined;
  }
  return parsed;
}

function parseFreshnessDays(value: string | null): FreshnessDays | undefined {
  if (!value) {
    return undefined;
  }
  const parsed = Number.parseInt(value, 10);
  return (FRESHNESS_DAYS as readonly number[]).includes(parsed)
    ? (parsed as FreshnessDays)
    : undefined;
}

export function parseBooleanFlag(value: string | null): boolean {
  if (!value) {
    return false;
  }
  const normalized = value.trim().toLowerCase();
  return (
    normalized === "1" ||
    normalized === "true" ||
    normalized === "yes" ||
    normalized === "on"
  );
}

export function parseJobsQuery(params: URLSearchParams): JobsQueryInput {
  const q = (params.get("q") ?? "").trim().slice(0, 200);

  const { single: mode, multi: modes } = parseMultiEnum(
    params.get("mode"),
    WORK_MODES,
    "mode",
    "modes",
    params,
  );
  const { single: role, multi: roles } = parseMultiEnum(
    params.get("role"),
    ROLE_CATEGORIES,
    "role",
    "roles",
    params,
  );
  const { single: region, multi: regions } = parseMultiEnum(
    params.get("region"),
    REGIONS,
    "region",
    "regions",
    params,
  );
  const { single: exp, multi: exps } = parseMultiEnum(
    params.get("exp"),
    EXP_FILTERS,
    "exp",
    "exps",
    params,
  );
  const { single: source, multi: sources } = parseMultiEnum(
    params.get("source"),
    SOURCES,
    "source",
    "sources",
    params,
  );

  return {
    q: q.length > 0 ? q : undefined,
    mode,
    modes,
    role,
    roles,
    region,
    regions,
    exp,
    exps,
    source,
    sources,
    tags: parseTags(params.get("tags")),
    excludeTags: parseExcludeTags(
      params.get("exclude_tags") ?? params.get("not_tags"),
    ),
    tagMode: parseTagMode(params.get("tag_mode") ?? params.get("tagMode")),
    days: parseFreshnessDays(params.get("days")),
    salaryOnly: parseBooleanFlag(
      params.get("salary") ?? params.get("salaryOnly"),
    ),
    interests: parseBooleanFlag(params.get("interests")),
    minSalary: parseMinSalary(
      params.get("min_salary") ?? params.get("minSalary"),
    ),
    ...(() => {
      const queries = parseFreeTextList(params.getAll("queries").join(","));
      return queries.length > 0 ? { queries } : {};
    })(),
    ...(() => {
      const locations = parseFreeTextList(
        params.getAll("locations").join(",") ||
          params.getAll("location").join(","),
      );
      return locations.length > 0 ? { locations } : {};
    })(),
    nl: parseBooleanFlag(params.get("nl")),
    scored: parseBooleanFlag(params.get("scored")),
    eligibleCountry:
      params.get("eligible_country") ?? params.get("country") ?? undefined,
    geoMode:
      (() => {
        const raw = params.get("geo_mode") ?? params.get("geoMode");
        if (!raw) {
          return undefined;
        }
        const normalized = raw.trim().toLowerCase();
        return normalized === "confirmed" ||
          normalized === "include_uncertain"
          ? normalized
          : undefined;
      })(),
    excludeTerms: parseFreeTextList(
      params.get("exclude_terms") ?? params.get("excludeTerms"),
    ),
    sort: (() => {
      const raw = params.get("sort");
      if (
        raw === "newest" ||
        raw === "salary_desc" ||
        raw === "best_match"
      ) {
        return raw;
      }
      return "remote_first";
    })(),
    page: clampInt(params.get("page"), 1, 1, 50),
    pageSize: clampInt(
      params.get("page_size") ?? params.get("pageSize"),
      25,
      1,
      50,
    ),
  };
}
