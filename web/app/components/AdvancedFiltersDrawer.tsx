import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { JobFacets } from "../db/queries";
import {
  EXP_FILTERS,
  REGIONS,
  ROLE_CATEGORIES,
  SOURCE_TIERS,
  WORK_MODES,
  type ExperienceFilter,
  type Region,
  type RoleCategory,
  type SortOrder,
  type Source,
  type WorkMode,
} from "../lib/validation";
import { formatTagLabel } from "../lib/tagTaxonomy";
import { radarFiltersToSearchParams, type RadarFilters } from "../lib/radars";

interface AdvancedFiltersDrawerProps {
  open: boolean;
  onClose: () => void;
  onApply: (filters: RadarFilters) => void;
  onOpenTagsModal: () => void;
  filters: RadarFilters;
  sort: SortOrder;
  useInterests: boolean;
  initialTotal: number;
  facets: JobFacets | null;
}

const REGION_LABELS: Record<string, string> = {
  global: "Anywhere",
  us: "US / N. America",
  eu: "EU / UK / EMEA",
  india: "India",
  apac: "APAC",
  latam: "LATAM",
  other: "Other",
};

const REGION_TZ: Record<string, string> = {
  global: "UTC",
  us: "PST–EST",
  eu: "CET/GMT",
  india: "IST",
  apac: "SGT/AEST",
  latam: "BRT/ART",
  other: "Other",
};

const MODE_DOT: Record<WorkMode, string> = {
  remote: "bg-remote",
  hybrid: "bg-warn",
  onsite: "bg-muted",
  unknown: "bg-hairline-strong",
};

const SOURCE_TIER_LABELS: Record<string, string> = {
  startups: "YC & HN Startups",
  ats: "Direct Company ATS",
  remote_boards: "Remote Job Boards",
  early_career: "New Grad & Internships",
  web3: "Web3 & Crypto Boards",
};

const SALARY_STEPS: Array<{ label: string; minSalary: number | null; salaryOnly?: boolean }> = [
  { label: "Any", minSalary: null, salaryOnly: false },
  { label: "Disclosed", minSalary: null, salaryOnly: true },
  { label: "$60K+", minSalary: 60_000 },
  { label: "$100K+", minSalary: 100_000 },
  { label: "$140K+", minSalary: 140_000 },
  { label: "$180K+", minSalary: 180_000 },
  { label: "$220K+", minSalary: 220_000 },
];

const EXPERIENCE_LABELS: Record<string, string> = {
  beginner: "0 yrs (Fresher & Intern)",
  internship: "Internship",
  fresher: "0 yrs / Fresher",
  entry: "0-1 yrs / Entry",
  junior_mid: "1–3 yrs",
  mid: "3–5 yrs",
  senior: "5+ yrs / Senior",
  unspecified: "Unspecified",
};

const ROLE_LABELS: Record<string, string> = {
  backend: "Backend",
  frontend: "Frontend",
  fullstack: "Fullstack",
  swe: "Software Eng",
  mobile: "Mobile",
  devops: "DevOps",
  ai_ml: "AI / ML",
  security: "Security",
  data: "Data",
  product: "Product",
  uncertain: "Uncertain",
  other: "Other",
};

const MODE_LABELS: Record<WorkMode, string> = {
  remote: "Remote",
  hybrid: "Hybrid",
  onsite: "Onsite",
  unknown: "Unknown",
};

function splitTextList(value: string): string[] {
  const result: string[] = [];
  for (const part of value.split(/[,\n]/)) {
    const trimmed = part.trim().slice(0, 120);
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

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const facetCount = (
  facets: JobFacets | null,
  key: "workModes" | "roleCategories" | "regions" | "experienceLevels" | "sources",
  value: string,
): number => {
  return facets?.[key]?.find((entry) => entry.value === value)?.count ?? 0;
};

function renderFacetCount(facets: JobFacets | null, value: number) {
  if (!facets) {
    return (
      <span aria-hidden="true" className="inline-block animate-pulse text-muted">
        —
      </span>
    );
  }
  return <span className="tabular-nums">{value.toLocaleString("en-US")}</span>;
}

export function AdvancedFiltersDrawer({
  open,
  onClose,
  onApply,
  onOpenTagsModal,
  filters,
  sort,
  useInterests,
  initialTotal,
  facets,
}: AdvancedFiltersDrawerProps) {
  const drawerRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const facetsLoaded = facets !== null;
  const [modes, setModes] = useState<WorkMode[]>(() =>
    filters.modes?.length ? filters.modes : filters.mode ? [filters.mode] : [],
  );
  const [roles, setRoles] = useState<RoleCategory[]>(() =>
    filters.roles?.length ? filters.roles : filters.role ? [filters.role] : [],
  );
  const [regions, setRegions] = useState<Region[]>(() =>
    filters.regions?.length ? filters.regions : filters.region ? [filters.region] : [],
  );
  const [exps, setExps] = useState<ExperienceFilter[]>(() =>
    filters.exps?.length ? filters.exps : filters.exp ? [filters.exp] : [],
  );
  const [sources, setSources] = useState<Source[]>(() => filters.sources ?? []);
  const [salaryOnly, setSalaryOnly] = useState<boolean>(filters.salaryOnly);
  const [minSalary, setMinSalary] = useState<number | null>(
    filters.minSalary ?? null,
  );
  const [tagMode, setTagMode] = useState<"all" | "any">(filters.tagMode ?? "all");
  const [includeTags, setIncludeTags] = useState<string[]>(filters.tags);
  const [excludeTags, setExcludeTags] = useState<string[]>(filters.excludeTags ?? []);
  const [queriesText, setQueriesText] = useState<string>(
    () => (filters.queries ?? []).join(", "),
  );
  const [locationsText, setLocationsText] = useState<string>(
    () => (filters.locations ?? []).join(", "),
  );
  const [minMatchScoreText, setMinMatchScoreText] = useState<string>(
    () => (filters.minMatchScore != null ? String(filters.minMatchScore) : ""),
  );
  const [liveCount, setLiveCount] = useState<number | null>(null);
  const [isCounting, setIsCounting] = useState(false);

  // Sync tag selections when modal applies updates while drawer stays open
  useEffect(() => {
    setIncludeTags(filters.tags);
    setExcludeTags(filters.excludeTags ?? []);
    setTagMode(filters.tagMode ?? "all");
  }, [filters.tags, filters.excludeTags, filters.tagMode]);

  useEffect(() => {
    if (!open) {
      return;
    }
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeButtonRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key === "Tab") {
        const container = drawerRef.current;
        if (!container) {
          return;
        }
        const focusables = Array.from(
          container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        ).filter((el) => el.offsetParent !== null);
        if (focusables.length === 0) {
          event.preventDefault();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (event.shiftKey) {
          if (!active || active === first || !container.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (!active || active === last || !container.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      document.body.style.overflow = previousOverflow;
      previousFocusRef.current?.focus();
      previousFocusRef.current = null;
    };
  }, [open, onClose]);

  const toggleItem = useCallback(<T extends string>(value: T, setter: (updater: (prev: T[]) => T[]) => void) => {
    setter((prev) => (prev.includes(value) ? prev.filter((item) => item !== value) : [...prev, value]));
  }, []);

  const toggleTier = useCallback((tierSources: readonly Source[]) => {
    setSources((prev) => {
      const allSelected = tierSources.every((s) => prev.includes(s));
      if (allSelected) {
        return prev.filter((s) => !tierSources.includes(s));
      }
      return Array.from(new Set([...prev, ...tierSources]));
    });
  }, []);

  const buildDraftFilters = useCallback((): RadarFilters => {
    const queries = splitTextList(queriesText);
    const locations = splitTextList(locationsText);
    const parsedMinMatchScore = Number.parseInt(minMatchScoreText, 10);
    const minMatchScore =
      Number.isFinite(parsedMinMatchScore) &&
      parsedMinMatchScore >= 0 &&
      parsedMinMatchScore <= 100
        ? parsedMinMatchScore
        : undefined;
    return {
      ...filters,
      mode: modes.length === 1 ? modes[0] : "",
      modes: modes.length > 1 ? modes : undefined,
      role: roles.length === 1 ? roles[0] : "",
      roles: roles.length > 1 ? roles : undefined,
      region: regions.length === 1 ? regions[0] : "",
      regions: regions.length > 1 ? regions : undefined,
      exp: exps.length === 1 ? exps[0] : "",
      exps: exps.length > 1 ? exps : undefined,
      sources: sources.length > 0 ? sources : undefined,
      salaryOnly,
      minSalary: minSalary ?? undefined,
      tagMode,
      tags: includeTags,
      excludeTags: excludeTags.length > 0 ? excludeTags : undefined,
      queries: queries.length > 0 ? queries : undefined,
      locations: locations.length > 0 ? locations : undefined,
      minMatchScore,
    };
  }, [
    filters,
    modes,
    roles,
    regions,
    exps,
    sources,
    salaryOnly,
    minSalary,
    tagMode,
    includeTags,
    excludeTags,
    queriesText,
    locationsText,
    minMatchScoreText,
  ]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const params = radarFiltersToSearchParams(buildDraftFilters());
      if (sort !== "remote_first") {
        params.set("sort", sort);
      }
      if (useInterests) {
        params.set("interests", "1");
      }
      params.set("count_only", "1");
      setIsCounting(true);
      fetch(`/api/jobs?${params.toString()}`, { signal: controller.signal })
        .then((response) => (response.ok ? (response.json() as Promise<{ total: number }>) : null))
        .then((data) => {
          setLiveCount(data ? data.total : null);
        })
        .catch((err) => {
          if (err instanceof Error && err.name === "AbortError") {
            return;
          }
          setLiveCount(null);
        })
        .finally(() => {
          setIsCounting(false);
        });
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, buildDraftFilters, sort, useInterests]);

  const previewCount = useMemo(
    () => liveCount ?? initialTotal,
    [liveCount, initialTotal],
  );

  const applyFilters = useCallback(() => {
    onApply(buildDraftFilters());
  }, [buildDraftFilters, onApply]);

  const clearAll = useCallback(() => {
    setModes([]);
    setRoles([]);
    setRegions([]);
    setExps([]);
    setSources([]);
    setSalaryOnly(false);
    setMinSalary(null);
    setTagMode("all");
    setIncludeTags([]);
    setExcludeTags([]);
    setQueriesText("");
    setLocationsText("");
    setMinMatchScoreText("");
  }, []);

  if (!open) {
    return null;
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Browse Filters"
      className="fixed inset-0 z-50 flex justify-end"
    >
      <div
        className="animate-drawer-backdrop fixed inset-0 bg-surface/75 backdrop-blur-sm"
        onClick={onClose}
      />
      <div
        ref={drawerRef}
        className="animate-drawer-panel relative z-10 flex h-full w-full max-w-md flex-col border-l border-hairline-strong bg-surface-1 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-hairline bg-surface px-4 py-3">
          <div className="flex items-baseline gap-2.5">
            <h2 className="text-base font-semibold text-heading">Browse</h2>
            <span className="font-mono text-xs tabular-nums text-muted">
              {facetsLoaded || initialTotal > 0 ? (
                (facets?.totalActive ?? initialTotal).toLocaleString("en-US")
              ) : (
                <span aria-hidden="true" className="inline-block animate-pulse">
                  —
                </span>
              )}
            </span>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            aria-label="Close filters drawer"
            onClick={onClose}
            className="h-7 rounded-md border border-hairline bg-surface-2 px-2.5 font-mono text-[11px] text-muted hover:bg-surface-hover hover:text-heading"
          >
            Esc
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-4">
          <section className="space-y-2.5">
            <div className="font-mono text-[11px] font-medium uppercase tracking-wide text-muted">
              Tags
            </div>
            <button
              type="button"
              onClick={() => onOpenTagsModal()}
              className="flex h-8 w-full items-center justify-center gap-1.5 rounded-md border border-hairline bg-surface-2 px-3 font-mono text-xs text-heading hover:bg-surface-hover"
            >
              <span className="text-accent font-bold">#</span>
              <span>Super Detailed Tags</span>
            </button>
            {includeTags.length > 0 || excludeTags.length > 0 ? (
              <div className="flex flex-wrap gap-1 pt-1">
                {includeTags.map((tag) => (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-1 rounded border border-accent bg-accent-soft px-2 py-0.5 font-mono text-[11px] text-accent"
                  >
                    +{formatTagLabel(tag)}
                    <button
                      type="button"
                      onClick={() => setIncludeTags((prev) => prev.filter((item) => item !== tag))}
                      className="ml-0.5 flex h-4 w-4 items-center justify-center rounded text-[11px] hover:bg-surface-hover"
                      aria-label={`Remove ${tag}`}
                    >
                      ×
                    </button>
                  </span>
                ))}
                {excludeTags.map((tag) => (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-1 rounded border border-danger bg-surface-2 px-2 py-0.5 font-mono text-[11px] text-danger"
                  >
                    -{formatTagLabel(tag)}
                    <button
                      type="button"
                      onClick={() => setExcludeTags((prev) => prev.filter((item) => item !== tag))}
                      className="ml-0.5 flex h-4 w-4 items-center justify-center rounded text-[11px] hover:bg-surface-hover"
                      aria-label={`Remove ${tag}`}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            ) : null}
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => setTagMode("all")}
                className={`h-7 rounded-md border font-mono text-[11px] transition-colors ${
                  tagMode === "all"
                    ? "border-accent bg-accent-soft text-accent"
                    : "border-hairline bg-surface-2 text-heading hover:bg-surface-hover"
                }`}
              >
                Match ALL (AND)
              </button>
              <button
                type="button"
                onClick={() => setTagMode("any")}
                className={`h-7 rounded-md border font-mono text-[11px] transition-colors ${
                  tagMode === "any"
                    ? "border-accent bg-accent-soft text-accent"
                    : "border-hairline bg-surface-2 text-heading hover:bg-surface-hover"
                }`}
              >
                Match ANY (OR)
              </button>
            </div>
          </section>

          <section className="space-y-1.5">
            <div className="font-mono text-[11px] font-medium uppercase tracking-wide text-muted">
              Work Mode
            </div>
            <div className="space-y-1">
              {WORK_MODES.map((mode) => {
                const checked = modes.includes(mode);
                return (
                  <label
                    key={mode}
                    className={`flex cursor-pointer items-center justify-between rounded-md border px-2.5 py-1.5 transition-colors ${
                      checked
                        ? "border-accent bg-accent-soft text-heading"
                        : "border-hairline bg-surface text-body hover:bg-surface-hover"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleItem(mode, setModes)}
                      className="sr-only"
                    />
                    <span className="flex items-center gap-2">
                      <span
                        aria-hidden="true"
                        className={`flex h-4 w-4 items-center justify-center rounded border text-[10px] font-mono ${
                          checked
                            ? "border-accent bg-accent text-accent-fg"
                            : "border-hairline bg-surface-2 text-transparent"
                        }`}
                      >
                        ✓
                      </span>
                      <span
                        aria-hidden="true"
                        className={`h-2 w-2 shrink-0 rounded-full ${MODE_DOT[mode]}`}
                      />
                      <span className="text-xs">{MODE_LABELS[mode]}</span>
                    </span>
                    <span className="font-mono text-[11px] tabular-nums text-muted">
                      {renderFacetCount(facets, facetCount(facets, "workModes", mode))}
                    </span>
                  </label>
                );
              })}
            </div>
          </section>

          <section className="space-y-1.5">
            <div className="font-mono text-[11px] font-medium uppercase tracking-wide text-muted">
              Region &amp; Timezone
            </div>
            <div className="space-y-1">
              {REGIONS.map((region) => {
                const checked = regions.includes(region);
                const label = REGION_LABELS[region] ?? region;
                const tz = REGION_TZ[region] ?? "UTC";
                return (
                  <label
                    key={region}
                    className={`flex cursor-pointer items-center justify-between rounded-md border px-2.5 py-1.5 transition-colors ${
                      checked
                        ? "border-accent bg-accent-soft text-heading"
                        : "border-hairline bg-surface text-body hover:bg-surface-hover"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleItem(region, setRegions)}
                      className="sr-only"
                    />
                    <span className="flex items-center gap-2">
                      <span
                        aria-hidden="true"
                        className={`flex h-4 w-4 items-center justify-center rounded border text-[10px] font-mono ${
                          checked
                            ? "border-accent bg-accent text-accent-fg"
                            : "border-hairline bg-surface-2 text-transparent"
                        }`}
                      >
                        ✓
                      </span>
                      <span className="text-xs">{label}</span>
                    </span>
                    <span className="flex items-center gap-2 font-mono text-[11px] text-muted">
                      <span>{tz}</span>
                      <span className="tabular-nums">
                        {renderFacetCount(facets, facetCount(facets, "regions", region))}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
          </section>

          <section className="space-y-1.5">
            <div className="font-mono text-[11px] font-medium uppercase tracking-wide text-muted">
              Experience Level
            </div>
            <div className="grid grid-cols-1 gap-1">
              {EXP_FILTERS.map((exp) => {
                const checked = exps.includes(exp);
                return (
                  <label
                    key={exp}
                    className={`flex cursor-pointer items-center justify-between rounded-md border px-2.5 py-1.5 transition-colors ${
                      checked
                        ? "border-accent bg-accent-soft text-heading"
                        : "border-hairline bg-surface text-body hover:bg-surface-hover"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleItem(exp, setExps)}
                      className="sr-only"
                    />
                    <span className="flex items-center gap-2">
                      <span
                        aria-hidden="true"
                        className={`flex h-4 w-4 items-center justify-center rounded border text-[10px] font-mono ${
                          checked
                            ? "border-accent bg-accent text-accent-fg"
                            : "border-hairline bg-surface-2 text-transparent"
                        }`}
                      >
                        ✓
                      </span>
                      <span className="text-xs">{EXPERIENCE_LABELS[exp] ?? exp}</span>
                    </span>
                    {exp !== "beginner" ? (
                      <span className="font-mono text-[11px] tabular-nums text-muted">
                        {renderFacetCount(facets, facetCount(facets, "experienceLevels", exp))}
                      </span>
                    ) : null}
                  </label>
                );
              })}
            </div>
          </section>

          <section className="space-y-1.5">
            <div className="font-mono text-[11px] font-medium uppercase tracking-wide text-muted">
              Role Category
            </div>
            <div className="grid grid-cols-2 gap-1">
              {ROLE_CATEGORIES.map((role) => {
                const checked = roles.includes(role);
                return (
                  <label
                    key={role}
                    className={`flex cursor-pointer items-center justify-between rounded-md border px-2 py-1.5 transition-colors ${
                      checked
                        ? "border-accent bg-accent-soft text-heading"
                        : "border-hairline bg-surface text-body hover:bg-surface-hover"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleItem(role, setRoles)}
                      className="sr-only"
                    />
                    <span className="flex items-center gap-1.5 truncate">
                      <span
                        aria-hidden="true"
                        className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border text-[9px] font-mono ${
                          checked
                            ? "border-accent bg-accent text-accent-fg"
                            : "border-hairline bg-surface-2 text-transparent"
                        }`}
                      >
                        ✓
                      </span>
                      <span className="truncate text-xs">{ROLE_LABELS[role] ?? role}</span>
                    </span>
                    <span className="font-mono text-[10px] tabular-nums text-muted">
                      {renderFacetCount(facets, facetCount(facets, "roleCategories", role))}
                    </span>
                  </label>
                );
              })}
            </div>
          </section>

          <section className="space-y-1.5">
            <div className="font-mono text-[11px] font-medium uppercase tracking-wide text-muted">
              Minimum Salary (USD eq.)
            </div>
            <div className="flex flex-wrap gap-1">
              {SALARY_STEPS.map((step) => {
                const active = step.salaryOnly
                  ? salaryOnly && minSalary === null
                  : step.minSalary === null
                    ? !salaryOnly && minSalary === null
                    : minSalary === step.minSalary;
                return (
                  <button
                    key={step.label}
                    type="button"
                    onClick={() => {
                      if (step.salaryOnly) {
                        setSalaryOnly(true);
                        setMinSalary(null);
                      } else if (step.minSalary === null) {
                        setSalaryOnly(false);
                        setMinSalary(null);
                      } else {
                        setSalaryOnly(false);
                        setMinSalary(step.minSalary);
                      }
                    }}
                    aria-pressed={active}
                    className={`h-7 rounded-md border px-2.5 font-mono text-[11px] transition-colors ${
                      active
                        ? "border-accent bg-accent-soft text-accent"
                        : "border-hairline bg-surface-2 text-heading hover:bg-surface-hover"
                    }`}
                  >
                    {step.label}
                  </button>
                );
              })}
            </div>
          </section>

          <section className="space-y-2.5">
            <div className="font-mono text-[11px] font-medium uppercase tracking-wide text-muted">
              Match &amp; Radar Queries
            </div>
            <label className="block space-y-1">
              <span className="font-mono text-[10px] uppercase tracking-wide text-muted">
                Role queries (comma or newline separated)
              </span>
              <textarea
                value={queriesText}
                onChange={(event) => setQueriesText(event.target.value)}
                rows={2}
                placeholder="software engineer intern, backend developer"
                className="w-full rounded-md border border-hairline bg-surface-2 px-2.5 py-1.5 text-xs text-heading outline-none placeholder:text-muted focus:border-accent"
              />
            </label>
            <label className="block space-y-1">
              <span className="font-mono text-[10px] uppercase tracking-wide text-muted">
                Locations (comma or newline separated)
              </span>
              <textarea
                value={locationsText}
                onChange={(event) => setLocationsText(event.target.value)}
                rows={2}
                placeholder="Dehradun, Rishikesh, Remote"
                className="w-full rounded-md border border-hairline bg-surface-2 px-2.5 py-1.5 text-xs text-heading outline-none placeholder:text-muted focus:border-accent"
              />
            </label>
            <label className="block space-y-1">
              <span className="flex items-center justify-between font-mono text-[10px] uppercase tracking-wide text-muted">
                <span>Minimum match score %</span>
                <span className="tabular-nums text-heading">
                  {minMatchScoreText || "Any"}
                </span>
              </span>
              <input
                type="number"
                min={0}
                max={100}
                step={5}
                value={minMatchScoreText}
                onChange={(event) => setMinMatchScoreText(event.target.value)}
                placeholder="Any"
                className="h-8 w-full rounded-md border border-hairline bg-surface-2 px-2.5 font-mono text-xs text-heading outline-none placeholder:text-muted focus:border-accent"
              />
            </label>
          </section>

          <section className="space-y-2">
            <div className="font-mono text-[11px] font-medium uppercase tracking-wide text-muted">
              Source Tiers
            </div>
            <div className="space-y-1.5">
              {Object.entries(SOURCE_TIERS).map(([tier, tierSources]) => {
                const allSelected = tierSources.every((s) => sources.includes(s));
                const someSelected = tierSources.some((s) => sources.includes(s));
                const tierCount = tierSources.reduce(
                  (sum, s) => sum + facetCount(facets, "sources", s),
                  0,
                );
                return (
                  <button
                    key={tier}
                    type="button"
                    onClick={() => toggleTier(tierSources)}
                    aria-pressed={allSelected}
                    className={`flex w-full items-center justify-between rounded-md border px-2.5 py-1.5 text-left transition-colors ${
                      allSelected
                        ? "border-accent bg-accent-soft text-heading"
                        : someSelected
                          ? "border-hairline-strong bg-surface-2 text-heading"
                          : "border-hairline bg-surface text-body hover:bg-surface-hover"
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <span
                        aria-hidden="true"
                        className={`flex h-4 w-4 items-center justify-center rounded border text-[10px] font-mono ${
                          allSelected
                            ? "border-accent bg-accent text-accent-fg"
                            : someSelected
                              ? "border-accent bg-accent-soft text-accent"
                              : "border-hairline bg-surface-2 text-transparent"
                        }`}
                      >
                        {allSelected ? "✓" : someSelected ? "–" : ""}
                      </span>
                      <span className="text-xs">{SOURCE_TIER_LABELS[tier] ?? tier}</span>
                    </span>
                    <span className="font-mono text-[11px] tabular-nums text-muted">
                      {renderFacetCount(facets, tierCount)}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-hairline bg-surface px-4 py-3">
          <button
            type="button"
            onClick={clearAll}
            className="h-8 rounded-md border border-hairline bg-surface-1 px-3 font-mono text-xs text-heading hover:bg-surface-hover"
          >
            Clear all
          </button>
          <button
            type="button"
            onClick={applyFilters}
            aria-live="polite"
            className="h-8 rounded-md border border-accent bg-accent px-4 font-mono text-xs font-medium tabular-nums text-accent-fg transition-opacity hover:opacity-90"
          >
            {isCounting
              ? "Counting…"
              : facetsLoaded || liveCount !== null || initialTotal > 0
                ? `✓ Show ${previewCount.toLocaleString("en-US")} jobs`
                : "✓ Show — jobs"}
          </button>
        </div>
      </div>
    </div>
  );
}
