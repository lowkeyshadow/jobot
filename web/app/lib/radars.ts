import { stripControlCharacters } from "./format";
import { normalizeTagAlias } from "./tagTaxonomy";
import {
  EXP_FILTERS,
  FRESHNESS_DAYS,
  REGIONS,
  ROLE_CATEGORIES,
  SOURCES,
  WORK_MODES,
  parseJobsQuery,
  type ExperienceFilter,
  type FreshnessDays,
  type Region,
  type RoleCategory,
  type Source,
  type WorkMode,
} from "./validation";

export type RadarView = "all" | "saved" | "hidden";
export type ThemeMode = "dark" | "light";

export interface RadarFilters {
  q: string;
  mode: WorkMode | "";
  modes?: WorkMode[];
  role: RoleCategory | "";
  roles?: RoleCategory[];
  region: Region | "";
  regions?: Region[];
  exp: ExperienceFilter | "";
  exps?: ExperienceFilter[];
  sources?: Source[];
  tags: string[];
  excludeTags?: string[];
  tagMode?: "all" | "any";
  minSalary?: number;
  days: FreshnessDays | null;
  salaryOnly: boolean;
  queries?: string[];
  locations?: string[];
  minMatchScore?: number;
  notifyNewMatches?: boolean;
  lastScannedAt?: string;
  eligibleCountry?: string;
  geoMode?: "confirmed" | "include_uncertain";
  excludeTerms?: string[];
}

export interface Radar {
  id: string;
  name: string;
  filters: RadarFilters;
  builtin: boolean;
  createdAt: string;
  notifyNewMatches?: boolean;
  lastScannedAt?: string;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const STORAGE_KEYS = {
  radars: "jobot.radars.v1",
  savedIds: "jobot.saved.v1",
  hiddenIds: "jobot.hidden.v1",
  theme: "jobot.theme.v1",
} as const;

const MAX_TAGS = 20;
const MAX_IDS = 2_000;
const MAX_RADARS = 50;
const TAG_PATTERN = /^[\p{L}\p{N}_+#.-]{1,64}$/u;
const ID_PATTERN = /^[A-Za-z0-9:._-]{1,128}$/;
const STARTER_CREATED_AT = "2026-01-01T00:00:00.000Z";

export const STARTER_RADARS: readonly Radar[] = [
  {
    id: "starter-remote-ts-rust",
    name: "Remote TypeScript & Rust",
    builtin: true,
    createdAt: STARTER_CREATED_AT,
    filters: {
      q: "",
      mode: "remote",
      role: "",
      roles: ["backend", "frontend", "fullstack", "swe", "mobile", "devops"],
      region: "",
      regions: ["global", "india"],
      exp: "",
      exps: ["internship", "fresher", "entry", "junior_mid"],
      tags: ["typescript", "rust"],
      tagMode: "any",
      eligibleCountry: "IN",
      geoMode: "confirmed",
      days: 14,
      salaryOnly: false,
    },
  },
  {
    id: "starter-india-backend",
    name: "India Backend",
    builtin: true,
    createdAt: STARTER_CREATED_AT,
    filters: {
      q: "",
      mode: "",
      role: "backend",
      roles: ["backend", "swe", "fullstack"],
      region: "",
      regions: [],
      exp: "",
      tags: [],
      eligibleCountry: "IN",
      geoMode: "confirmed",
      days: 14,
      salaryOnly: false,
    },
  },
  {
    id: "starter-fresh-ai-ml",
    name: "Remote AI / ML",
    builtin: true,
    createdAt: STARTER_CREATED_AT,
    filters: {
      q: "",
      mode: "remote",
      role: "ai_ml",
      region: "",
      regions: [],
      exp: "",
      exps: ["fresher", "entry", "junior_mid", "mid", "unspecified"],
      tags: [],
      excludeTags: [
        "annotation",
        "data-labeling",
        "translation",
        "evaluator",
      ],
      excludeTerms: [
        "annotator",
        "annotation",
        "data rater",
        "rater",
        "evaluator",
        "lyrics",
        "translation",
        "translator",
        "labeling",
        "labelling",
        "ai trainer",
      ],
      days: 7,
      salaryOnly: false,
    },
  },
  {
    id: "starter-india-internships",
    name: "India Internships",
    builtin: true,
    createdAt: STARTER_CREATED_AT,
    filters: {
      q: "",
      mode: "",
      role: "",
      roles: [
        "swe",
        "backend",
        "frontend",
        "fullstack",
        "mobile",
        "ai_ml",
        "data",
        "devops",
        "security",
      ],
      region: "",
      regions: ["india"],
      exp: "beginner",
      exps: ["internship", "fresher"],
      tags: [],
      eligibleCountry: "IN",
      geoMode: "confirmed",
      days: 14,
      salaryOnly: false,
      queries: [
        "software engineer intern",
        "software engineering intern",
        "swe intern",
        "sde intern",
        "backend intern",
        "frontend intern",
        "full stack intern",
        "fullstack intern",
        "developer intern",
        "engineering intern",
        "ai intern",
        "ml intern",
        "data intern",
        "devops intern",
        "graduate engineer trainee",
        "software intern",
      ],
    },
  },
];

export function emptyRadarFilters(): RadarFilters {
  return {
    q: "",
    mode: "",
    role: "",
    region: "",
    exp: "",
    tags: [],
    days: null,
    salaryOnly: false,
  };
}

export function cloneFilters(filters: RadarFilters): RadarFilters {
  return {
    q: filters.q,
    mode: filters.mode,
    modes: filters.modes ? [...filters.modes] : undefined,
    role: filters.role,
    roles: filters.roles ? [...filters.roles] : undefined,
    region: filters.region,
    regions: filters.regions ? [...filters.regions] : undefined,
    exp: filters.exp,
    exps: filters.exps ? [...filters.exps] : undefined,
    sources: filters.sources ? [...filters.sources] : undefined,
    tags: [...filters.tags],
    excludeTags: filters.excludeTags ? [...filters.excludeTags] : undefined,
    tagMode: filters.tagMode,
    minSalary: filters.minSalary,
    days: filters.days,
    salaryOnly: filters.salaryOnly,
    ...(filters.queries && filters.queries.length > 0
      ? { queries: [...filters.queries] }
      : {}),
    ...(filters.locations && filters.locations.length > 0
      ? { locations: [...filters.locations] }
      : {}),
    ...(filters.minMatchScore != null
      ? { minMatchScore: filters.minMatchScore }
      : {}),
    ...(filters.notifyNewMatches !== undefined
      ? { notifyNewMatches: filters.notifyNewMatches }
      : {}),
    ...(filters.lastScannedAt
      ? { lastScannedAt: filters.lastScannedAt }
      : {}),
    ...(typeof filters.eligibleCountry === "string" && filters.eligibleCountry.trim()
      ? { eligibleCountry: filters.eligibleCountry.trim() }
      : {}),
    ...(filters.geoMode ? { geoMode: filters.geoMode } : {}),
    ...(filters.excludeTerms && filters.excludeTerms.length > 0
      ? { excludeTerms: [...filters.excludeTerms] }
      : {}),
  };
}

export function cloneRadar(radar: Radar): Radar {
  const notify =
    radar.notifyNewMatches ?? radar.filters.notifyNewMatches;
  const lastScanned =
    radar.lastScannedAt ?? radar.filters.lastScannedAt;
  return {
    id: radar.id,
    name: radar.name,
    filters: cloneFilters(radar.filters),
    builtin: radar.builtin,
    createdAt: radar.createdAt,
    ...(notify !== undefined ? { notifyNewMatches: notify } : {}),
    ...(lastScanned ? { lastScannedAt: lastScanned } : {}),
  };
}

export function getBrowserStorage(): StorageLike | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) {
      return null;
    }
    return window.localStorage;
  } catch {
    return null;
  }
}

export function getRadars(
  storage: StorageLike | null = getBrowserStorage(),
): Radar[] {
  return [
    ...STARTER_RADARS.map(cloneRadar),
    ...loadCustomRadars(storage).map(cloneRadar),
  ];
}

export function loadCustomRadars(
  storage: StorageLike | null = getBrowserStorage(),
): Radar[] {
  const raw = readJson<unknown>(storage, STORAGE_KEYS.radars, []);
  if (!Array.isArray(raw)) {
    return [];
  }

  const seen = new Set<string>();
  const radars: Radar[] = [];

  for (const entry of raw) {
    const radar = normalizeRadar(entry);
    if (!radar || seen.has(radar.id)) {
      continue;
    }
    seen.add(radar.id);
    radars.push(radar);
    if (radars.length >= MAX_RADARS) {
      break;
    }
  }

  return radars;
}

export function addRadar(
  filters: RadarFilters,
  name: string,
  storage: StorageLike | null = getBrowserStorage(),
): Radar {
  const normalized = normalizeFilters(filters);
  const radar: Radar = {
    id: createId(),
    name: sanitizeName(name),
    filters: cloneFilters(normalized),
    builtin: false,
    createdAt: new Date().toISOString(),
    ...(normalized.notifyNewMatches !== undefined
      ? { notifyNewMatches: normalized.notifyNewMatches }
      : {}),
    ...(normalized.lastScannedAt
      ? { lastScannedAt: normalized.lastScannedAt }
      : {}),
  };

  const custom = loadCustomRadars(storage);
  custom.push(radar);
  writeJson(storage, STORAGE_KEYS.radars, custom.slice(-MAX_RADARS));

  return radar;
}

export function removeRadar(
  id: string,
  storage: StorageLike | null = getBrowserStorage(),
): Radar[] {
  const custom = loadCustomRadars(storage).filter((radar) => radar.id !== id);
  writeJson(storage, STORAGE_KEYS.radars, custom);
  return getRadars(storage);
}

export function loadSavedIds(
  storage: StorageLike | null = getBrowserStorage(),
): Set<string> {
  return loadIdSet(STORAGE_KEYS.savedIds, storage);
}

export function loadHiddenIds(
  storage: StorageLike | null = getBrowserStorage(),
): Set<string> {
  return loadIdSet(STORAGE_KEYS.hiddenIds, storage);
}

export function saveIdSet(
  key: string,
  ids: Iterable<string>,
  storage: StorageLike | null = getBrowserStorage(),
): void {
  writeJson(storage, key, Array.from(ids).slice(0, MAX_IDS));
}

export function toggleId(ids: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(ids);
  if (next.has(id)) {
    next.delete(id);
  } else {
    next.add(id);
  }
  return next;
}

export function toggleSavedId(
  id: string,
  storage: StorageLike | null = getBrowserStorage(),
): Set<string> {
  if (!ID_PATTERN.test(id)) {
    return loadSavedIds(storage);
  }
  const next = toggleId(loadSavedIds(storage), id);
  saveIdSet(STORAGE_KEYS.savedIds, next, storage);
  return next;
}

export function toggleHiddenId(
  id: string,
  storage: StorageLike | null = getBrowserStorage(),
): Set<string> {
  if (!ID_PATTERN.test(id)) {
    return loadHiddenIds(storage);
  }
  const next = toggleId(loadHiddenIds(storage), id);
  saveIdSet(STORAGE_KEYS.hiddenIds, next, storage);
  return next;
}

export function clearHiddenIds(
  storage: StorageLike | null = getBrowserStorage(),
): Set<string> {
  const empty = new Set<string>();
  saveIdSet(STORAGE_KEYS.hiddenIds, empty, storage);
  return empty;
}

export function loadTheme(
  storage: StorageLike | null = getBrowserStorage(),
): ThemeMode | null {
  const value = readString(storage, STORAGE_KEYS.theme);
  return value === "light" || value === "dark" ? value : null;
}

export function saveTheme(
  theme: ThemeMode,
  storage: StorageLike | null = getBrowserStorage(),
): void {
  writeString(storage, STORAGE_KEYS.theme, theme);
}

export function resolveTheme(
  storage: StorageLike | null = getBrowserStorage(),
): ThemeMode {
  return loadTheme(storage) ?? "dark";
}

export function applyThemeClass(
  theme: ThemeMode,
  doc: Document | null = typeof document === "undefined" ? null : document,
): void {
  if (!doc) {
    return;
  }
  const root = doc.documentElement;
  root.classList.toggle("light", theme === "light");
  root.dataset.theme = theme;
}

export function radarFiltersToSearchParams(
  filters: RadarFilters,
): URLSearchParams {
  const params = new URLSearchParams();
  const normalized = normalizeFilters(filters);
  if (normalized.q) {
    params.set("q", normalized.q);
  }
  if (normalized.mode) {
    params.set("mode", normalized.mode);
  }
  if (normalized.modes && normalized.modes.length > 0) {
    params.set("modes", normalized.modes.join(","));
  }
  if (normalized.role) {
    params.set("role", normalized.role);
  }
  if (normalized.roles && normalized.roles.length > 0) {
    params.set("roles", normalized.roles.join(","));
  }
  if (normalized.region) {
    params.set("region", normalized.region);
  }
  if (normalized.regions && normalized.regions.length > 0) {
    params.set("regions", normalized.regions.join(","));
  }
  if (normalized.exp) {
    params.set("exp", normalized.exp);
  }
  if (normalized.exps && normalized.exps.length > 0) {
    params.set("exps", normalized.exps.join(","));
  }
  if (normalized.sources && normalized.sources.length > 0) {
    params.set("sources", normalized.sources.join(","));
  }
  if (normalized.tags.length > 0) {
    params.set("tags", normalized.tags.join(","));
  }
  if (normalized.excludeTags && normalized.excludeTags.length > 0) {
    params.set("exclude_tags", normalized.excludeTags.join(","));
  }
  if (normalized.tagMode && normalized.tagMode !== "all") {
    params.set("tag_mode", normalized.tagMode);
  }
  if (normalized.minSalary != null && normalized.minSalary > 0) {
    params.set("min_salary", String(normalized.minSalary));
  }
  if (normalized.days) {
    params.set("days", String(normalized.days));
  }
  if (normalized.salaryOnly) {
    params.set("salary", "1");
  }
  if (normalized.queries && normalized.queries.length > 0) {
    params.set("queries", normalized.queries.join(","));
  }
  if (normalized.locations && normalized.locations.length > 0) {
    params.set("locations", normalized.locations.join(","));
  }
  if (normalized.eligibleCountry) {
    params.set("country", normalized.eligibleCountry);
  }
  if (normalized.geoMode) {
    params.set("geo_mode", normalized.geoMode);
  }
  if (normalized.excludeTerms && normalized.excludeTerms.length > 0) {
    params.set("exclude_terms", normalized.excludeTerms.join(","));
  }
  if (normalized.minMatchScore != null && normalized.minMatchScore > 0) {
    params.set("min_match_score", String(normalized.minMatchScore));
  }
  if (normalized.notifyNewMatches !== undefined) {
    params.set("notify", normalized.notifyNewMatches ? "1" : "0");
  }
  if (normalized.lastScannedAt) {
    params.set("last_scanned_at", normalized.lastScannedAt);
  }
  return params;
}

export function searchParamsToRadarFilters(
  params: URLSearchParams,
): RadarFilters {
  const parsed = parseJobsQuery(params);
  const hasModes = params.has("modes");
  const hasRoles = params.has("roles");
  const hasRegions = params.has("regions");
  const hasExps = params.has("exps");
  const hasSources = params.has("sources");
  const hasExcludeTags = params.has("exclude_tags") || params.has("not_tags");
  const hasTagMode = params.has("tag_mode") || params.has("tagMode");
  const hasMinSalary = params.has("min_salary") || params.has("minSalary");
  const hasEligibleCountry = params.has("country") || params.has("eligible_country");
  const hasGeoMode = params.has("geo_mode") || params.has("geoMode");
  const hasExcludeTerms = params.has("exclude_terms") || params.has("excludeTerms");
  const queries = normalizeStringList(
    params.get("queries") ?? params.get("query"),
    120,
    20,
  );
  const locations = normalizeStringList(
    params.get("locations") ?? params.get("location"),
    120,
    20,
  );
  const minMatchScore = parseOptionalScore(
    params.get("min_match_score") ?? params.get("minMatchScore"),
  );
  const notifyParam =
    params.get("notify") ?? params.get("notify_new_matches") ?? params.get("notifyNewMatches");
  const notifyNewMatches =
    notifyParam == null
      ? undefined
      : ["1", "true", "yes", "on"].includes(notifyParam.trim().toLowerCase())
        ? true
        : false;
  const lastScannedAt =
    params.get("last_scanned_at") ?? params.get("lastScannedAt") ?? undefined;
  
  return {
    q: parsed.q ?? "",
    mode: parsed.mode ?? "",
    modes: hasModes ? parsed.modes : undefined,
    role: parsed.role ?? "",
    roles: hasRoles ? parsed.roles : undefined,
    region: parsed.region ?? "",
    regions: hasRegions ? parsed.regions : undefined,
    exp: parsed.exp ?? "",
    exps: hasExps ? parsed.exps : undefined,
    sources: hasSources ? parsed.sources : undefined,
    tags: parsed.tags,
    excludeTags: hasExcludeTags ? parsed.excludeTags : undefined,
    tagMode: hasTagMode ? parsed.tagMode : undefined,
    minSalary: hasMinSalary ? parsed.minSalary : undefined,
    days: parsed.days ?? null,
    salaryOnly: parsed.salaryOnly,
    ...(queries.length > 0 ? { queries } : {}),
    ...(locations.length > 0 ? { locations } : {}),
    ...(hasEligibleCountry
      ? { eligibleCountry: params.get("country") ?? params.get("eligible_country") ?? undefined }
      : {}),
    ...(hasGeoMode ? { geoMode: parsed.geoMode } : {}),
    ...(hasExcludeTerms ? { excludeTerms: parsed.excludeTerms } : {}),
    ...(minMatchScore != null ? { minMatchScore } : {}),
    ...(notifyNewMatches !== undefined ? { notifyNewMatches } : {}),
    ...(lastScannedAt ? { lastScannedAt: lastScannedAt.slice(0, 64) } : {}),
  };
}

export function parseTagList(value: string | null | undefined): string[] {
  if (!value) {
    return [];
  }
  return Array.from(
    new Set(
      value
        .split(",")
        .map((tag) => normalizeTagAlias(tag.trim()))
        .filter((tag) => TAG_PATTERN.test(tag)),
    ),
  ).slice(0, MAX_TAGS);
}

export function sameFilters(a: RadarFilters, b: RadarFilters): boolean {
  const left = normalizeFilters(a);
  const right = normalizeFilters(b);
  return (
    left.q === right.q &&
    left.mode === right.mode &&
    arraysEqual(left.modes, right.modes) &&
    left.role === right.role &&
    arraysEqual(left.roles, right.roles) &&
    left.region === right.region &&
    arraysEqual(left.regions, right.regions) &&
    left.exp === right.exp &&
    arraysEqual(left.exps, right.exps) &&
    arraysEqual(left.sources, right.sources) &&
    left.days === right.days &&
    left.salaryOnly === right.salaryOnly &&
    left.tags.length === right.tags.length &&
    left.tags.every((tag, index) => tag === right.tags[index]) &&
    arraysEqual(left.excludeTags, right.excludeTags) &&
    left.tagMode === right.tagMode &&
    left.minSalary === right.minSalary &&
    arraysEqual(left.queries, right.queries) &&
    arraysEqual(left.locations, right.locations) &&
    left.eligibleCountry === right.eligibleCountry &&
    left.geoMode === right.geoMode &&
    arraysEqual(left.excludeTerms, right.excludeTerms) &&
    left.minMatchScore === right.minMatchScore &&
    left.notifyNewMatches === right.notifyNewMatches &&
    left.lastScannedAt === right.lastScannedAt
  );
}

function arraysEqual<T>(a: T[] | undefined, b: T[] | undefined): boolean {
  if (!a && !b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  if (a.length !== b.length) {
    return false;
  }
  return a.every((val, index) => val === b[index]);
}

export function countActiveFilters(filters: RadarFilters): number {
  const normalized = normalizeFilters(filters);
  return [
    normalized.q,
    normalized.mode,
    normalized.modes && normalized.modes.length > 0 ? "modes" : "",
    normalized.role,
    normalized.roles && normalized.roles.length > 0 ? "roles" : "",
    normalized.region,
    normalized.regions && normalized.regions.length > 0 ? "regions" : "",
    normalized.exp,
    normalized.exps && normalized.exps.length > 0 ? "exps" : "",
    normalized.sources && normalized.sources.length > 0 ? "sources" : "",
    normalized.tags.length > 0 ? "tags" : "",
    normalized.excludeTags && normalized.excludeTags.length > 0 ? "excludeTags" : "",
    normalized.tagMode && normalized.tagMode !== "all" ? "tagMode" : "",
    normalized.minSalary != null && normalized.minSalary > 0 ? "minSalary" : "",
    normalized.days ? "days" : "",
    normalized.salaryOnly ? "salary" : "",
    normalized.queries && normalized.queries.length > 0 ? "queries" : "",
    normalized.locations && normalized.locations.length > 0 ? "locations" : "",
    normalized.minMatchScore != null && normalized.minMatchScore > 0
      ? "minMatchScore"
      : "",
    normalized.eligibleCountry ? "eligibleCountry" : "",
    normalized.geoMode ? "geoMode" : "",
    normalized.excludeTerms && normalized.excludeTerms.length > 0
      ? "excludeTerms"
      : "",
  ].filter(Boolean).length;
}

export function formatRadarSummary(filters: RadarFilters): string {
  const normalized = normalizeFilters(filters);
  const parts = [
    normalized.q ? `"${normalized.q}"` : "",
    normalized.mode,
    normalized.modes && normalized.modes.length > 0
      ? normalized.modes.join(",")
      : "",
    normalized.role,
    normalized.roles && normalized.roles.length > 0
      ? normalized.roles.join(",")
      : "",
    normalized.region,
    normalized.regions && normalized.regions.length > 0
      ? normalized.regions.join(",")
      : "",
    normalized.exp,
    normalized.exps && normalized.exps.length > 0
      ? normalized.exps.join(",")
      : "",
    normalized.sources && normalized.sources.length > 0
      ? normalized.sources.join(",")
      : "",
    ...normalized.tags,
    normalized.excludeTags && normalized.excludeTags.length > 0
      ? normalized.excludeTags.map((t) => `!${t}`).join(",")
      : "",
    normalized.tagMode && normalized.tagMode !== "all"
      ? `tagMode:${normalized.tagMode}`
      : "",
    normalized.minSalary != null && normalized.minSalary > 0
      ? `min$${normalized.minSalary.toLocaleString()}`
      : "",
    normalized.days ? `${normalized.days}d` : "",
    normalized.salaryOnly ? "salary" : "",
    ...(normalized.queries ?? []),
    normalized.locations && normalized.locations.length > 0
      ? normalized.locations.join(",")
      : "",
    normalized.minMatchScore != null && normalized.minMatchScore > 0
      ? `match≥${normalized.minMatchScore}%`
      : "",
    normalized.eligibleCountry
      ? `country:${normalized.eligibleCountry}`
      : "",
    normalized.geoMode ? `geo:${normalized.geoMode}` : "",
    normalized.excludeTerms && normalized.excludeTerms.length > 0
      ? normalized.excludeTerms.map((t) => `!term:${t}`).join(",")
      : "",
  ].filter(Boolean);

  return parts.length > 0 ? parts.join(" · ") : "All jobs";
}

export function suggestRadarName(filters: RadarFilters): string {
  const normalized = normalizeFilters(filters);
  const parts = [
    normalized.q,
    normalized.role ? titleCase(normalized.role) : "",
    normalized.region ? titleCase(normalized.region) : "",
    normalized.exp ? titleCase(normalized.exp) : "",
    normalized.mode ? titleCase(normalized.mode) : "",
    ...(normalized.queries ?? []).slice(0, 1),
    ...normalized.tags.slice(0, 2),
    ...(normalized.locations ?? []).slice(0, 1),
    normalized.days ? `${normalized.days}d` : "",
    normalized.salaryOnly ? "salary" : "",
  ].filter(Boolean);

  return sanitizeName(parts.slice(0, 4).join(" · ") || "Custom radar");
}

export function normalizeFilters(input: unknown): RadarFilters {
  const record = isRecord(input) ? input : {};
  return {
    q: typeof record.q === "string" ? record.q.trim().slice(0, 200) : "",
    mode: normalizeEnum<WorkMode>(record.mode, WORK_MODES),
    modes: normalizeEnumArray<WorkMode>(record.modes, WORK_MODES),
    role: normalizeEnum<RoleCategory>(record.role, ROLE_CATEGORIES),
    roles: normalizeEnumArray<RoleCategory>(record.roles, ROLE_CATEGORIES),
    region: normalizeEnum<Region>(record.region, REGIONS),
    regions: normalizeEnumArray<Region>(record.regions, REGIONS),
    exp: normalizeEnum<ExperienceFilter>(record.exp, EXP_FILTERS),
    exps: normalizeEnumArray<ExperienceFilter>(record.exps, EXP_FILTERS),
    sources: normalizeEnumArray<Source>(record.sources, SOURCES),
    tags: normalizeTags(record.tags, false) ?? [],
    excludeTags: normalizeTags(record.excludeTags, true),
    tagMode:
      record.tagMode === "any" ? "any" : record.tagMode === "all" ? "all" : undefined,
    minSalary:
      typeof record.minSalary === "number" && record.minSalary > 0
        ? record.minSalary
        : undefined,
    days: normalizeDays(record.days),
    salaryOnly: record.salaryOnly === true,
    ...(() => {
      const queries = normalizeStringList(record.queries, 120, 20);
      return queries.length > 0 ? { queries } : {};
    })(),
    ...(() => {
      const locations = normalizeStringList(record.locations, 120, 20);
      return locations.length > 0 ? { locations } : {};
    })(),
    ...(() => {
      const minMatchScore =
        typeof record.minMatchScore === "number" &&
        Number.isFinite(record.minMatchScore) &&
        record.minMatchScore >= 0 &&
        record.minMatchScore <= 100
          ? Math.round(record.minMatchScore)
          : undefined;
      return minMatchScore !== undefined ? { minMatchScore } : {};
    })(),
    ...(typeof record.notifyNewMatches === "boolean"
      ? { notifyNewMatches: record.notifyNewMatches }
      : {}),
    ...(typeof record.lastScannedAt === "string" && record.lastScannedAt.trim()
      ? { lastScannedAt: record.lastScannedAt.trim().slice(0, 64) }
      : {}),
    ...(typeof record.eligibleCountry === "string" && record.eligibleCountry.trim()
      ? { eligibleCountry: record.eligibleCountry.trim() }
      : {}),
    ...(record.geoMode === "confirmed" || record.geoMode === "include_uncertain"
      ? { geoMode: record.geoMode }
      : {}),
    ...(Array.isArray(record.excludeTerms)
      ? {
          excludeTerms: record.excludeTerms
            .filter((entry): entry is string => typeof entry === "string")
            .map((entry) => entry.trim().slice(0, 120))
            .filter((entry) => entry.length > 0)
            .slice(0, 20),
        }
      : {}),
  };
}

function normalizeEnumArray<T extends string>(
  value: unknown,
  allowed: readonly T[],
): T[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const result: T[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") {
      continue;
    }
    const normalized = entry.trim().toLowerCase();
    if (
      (allowed as readonly string[]).includes(normalized) &&
      !result.includes(normalized as T)
    ) {
      result.push(normalized as T);
    }
  }
  return result.length > 0 ? result : undefined;
}

function normalizeRadar(value: unknown): Radar | null {
  if (!isRecord(value)) {
    return null;
  }
  if (typeof value.id !== "string" || typeof value.name !== "string") {
    return null;
  }

  const id = value.id.trim().slice(0, 64);
  const name = sanitizeName(value.name);
  if (!ID_PATTERN.test(id) || !name) {
    return null;
  }

  const filters = normalizeFilters(value.filters);
  const notify =
    typeof value.notifyNewMatches === "boolean"
      ? value.notifyNewMatches
      : filters.notifyNewMatches;
  const lastScanned =
    typeof value.lastScannedAt === "string" && value.lastScannedAt.trim()
      ? value.lastScannedAt.trim().slice(0, 64)
      : filters.lastScannedAt;
  return {
    id,
    name,
    filters,
    builtin: false,
    createdAt:
      typeof value.createdAt === "string"
        ? value.createdAt.slice(0, 32)
        : STARTER_CREATED_AT,
    ...(notify !== undefined ? { notifyNewMatches: notify } : {}),
    ...(lastScanned ? { lastScannedAt: lastScanned } : {}),
  };
}

function normalizeStringList(
  value: unknown,
  maxLength: number,
  maxItems: number,
): string[] {
  const rawValues = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",")
      : [];
  const result: string[] = [];
  for (const entry of rawValues) {
    if (typeof entry !== "string") {
      continue;
    }
    const trimmed = stripControlCharacters(entry).trim().slice(0, maxLength);
    if (trimmed && !result.some((existing) => existing.toLowerCase() === trimmed.toLowerCase())) {
      result.push(trimmed);
    }
    if (result.length >= maxItems) {
      break;
    }
  }
  return result;
}

function parseOptionalScore(value: string | null): number | undefined {
  if (!value) {
    return undefined;
  }
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
    return undefined;
  }
  return parsed;
}

function normalizeEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
): T | "" {
  if (typeof value !== "string") {
    return "";
  }
  const normalized = value.trim().toLowerCase();
  return (allowed as readonly string[]).includes(normalized)
    ? (normalized as T)
    : "";
}

function normalizeDays(value: unknown): FreshnessDays | null {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Number.parseInt(value, 10)
        : Number.NaN;
  return (FRESHNESS_DAYS as readonly number[]).includes(parsed)
    ? (parsed as FreshnessDays)
    : null;
}

function normalizeTags(value: unknown, optional = false): string[] | undefined {
  if (!Array.isArray(value)) {
    return optional ? undefined : [];
  }
  const tags: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") {
      continue;
    }
    const tag = normalizeTagAlias(entry.trim());
    if (TAG_PATTERN.test(tag) && !tags.includes(tag)) {
      tags.push(tag);
    }
    if (tags.length >= MAX_TAGS) {
      break;
    }
  }
  return tags.length > 0 || !optional ? tags : undefined;
}

function normalizeIdList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const ids: string[] = [];
  for (const entry of value) {
    if (typeof entry === "string" && ID_PATTERN.test(entry)) {
      ids.push(entry);
    }
    if (ids.length >= MAX_IDS) {
      break;
    }
  }
  return ids;
}

function loadIdSet(
  key: string,
  storage: StorageLike | null,
): Set<string> {
  return new Set(normalizeIdList(readJson<unknown>(storage, key, [])));
}

function sanitizeName(value: string): string {
  return (
    stripControlCharacters(value)
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80) || "Custom radar"
  );
}

function titleCase(value: string): string {
  return value
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function createId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }
  const random = Math.random().toString(36).slice(2, 12);
  return `radar-${Date.now().toString(36)}-${random}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readString(
  storage: StorageLike | null,
  key: string,
): string | null {
  if (!storage) {
    return null;
  }
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function writeString(
  storage: StorageLike | null,
  key: string,
  value: string,
): void {
  if (!storage) {
    return;
  }
  try {
    storage.setItem(key, value);
  } catch {
    // Ignore quota or privacy-mode failures: radars remain session-local.
  }
}

function readJson<T>(
  storage: StorageLike | null,
  key: string,
  fallback: T,
): T {
  const raw = readString(storage, key);
  if (!raw) {
    return fallback;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(
  storage: StorageLike | null,
  key: string,
  value: unknown,
): void {
  writeString(storage, key, JSON.stringify(value));
}
