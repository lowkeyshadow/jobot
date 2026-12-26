import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from "react";
import type { JobFacets } from "../db/queries";
import {
  TAG_CATEGORIES,
  TAG_SET,
  type TagCategory,
  formatTagLabel,
} from "../lib/tagTaxonomy";
import { radarFiltersToSearchParams, type RadarFilters } from "../lib/radars";
import {
  EXP_FILTERS,
  REGIONS,
  ROLE_CATEGORIES,
  type ExperienceFilter,
  type Region,
  type RoleCategory,
  type SortOrder,
} from "../lib/validation";

interface SuperDetailedTagsModalProps {
  open: boolean;
  onClose: () => void;
  onApply: (filters: Pick<
    RadarFilters,
    | "tags"
    | "excludeTags"
    | "tagMode"
    | "role"
    | "roles"
    | "region"
    | "regions"
    | "exp"
    | "exps"
  >) => void;
  facets: JobFacets | null;
  currentFilters: RadarFilters;
  sort: SortOrder;
  useInterests: boolean;
  initialTags: string[];
  initialExcludeTags: string[];
  initialTagMode: "all" | "any";
  initialTotal: number;
  applyLabel?: string;
  hideMatchMode?: boolean;
}

const TAG_ICONS: Record<string, JSX.Element> = {
  code: (
    <svg className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" />
    </svg>
  ),
  layout: (
    <svg className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M3 9h18M9 9v11" />
    </svg>
  ),
  server: (
    <svg className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="3" y="4" width="18" height="6" rx="1.5" />
      <rect x="3" y="14" width="18" height="6" rx="1.5" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M7 7h.01M7 17h.01" />
    </svg>
  ),
  brain: (
    <svg className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M11.049 2.927c.3-.921 1.603-.921 1.902 0l1.519 4.674a1 1 0 001.519 .892l4.674.302a1 1 0 01.892 1.519l.302 4.674a1 1 0 01-1.519 .892l-4.674-.302a1 1 0 00-.892-1.519l-.302-4.674a1 1 0 01-.158-1.028c.3-.921 1.603-.921 1.902 0l1.519 4.674a1 1 0 001.519 .892l4.674 .302c.318 .021 .618 .244 .892 .552l.302 4.674a1 1 0 01-1.519 .892l-4.674-.302a1 1 0 00-1.519 .892l-.302 4.674a1 1 0 01-.158 1.028c-.3 .921-1.603 .921-1.902 0l-1.519-4.674a1 1 0 00-1.519-.892l-4.674-.302a1 1 0 01-.892-1.519l-.302-4.674a1 1 0 00.158 1.028z" />
    </svg>
  ),
  cloud: (
    <svg className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M3.055 11H5a2 2 0 012 2v1a2 2 0 002 2 2 2 0 012-2v-1a2 2 0 012-2h2a2 2 0 012 2v1a2 2 0 002 2 2 2 0 012-2v-1a2 2 0 012-2h2a2 2 0 012 2v1a2 2 0 002 2 2 2 0 012-2v-1a2 2 0 012-2h2a2 2 0 012 2" />
    </svg>
  ),
  database: (
    <svg className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24" aria-hidden="true">
      <ellipse cx="12" cy="5" rx="8" ry="3" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M4 5v6c0 1.66 3.58 3 8 3s8-1.34 8-3V5M4 11v6c0 1.66 3.58 3 8 3s8-1.34 8-3v-6" />
    </svg>
  ),
  smartphone: (
    <svg className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 18h.01M8 21h8a2 2 0 002-2V5a2 2 0 00-2-2H8a2 2 0 00-2 2v14a2 2 0 002 2z" />
    </svg>
  ),
  globe: (
    <svg className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M21 12a9 9 0 01-9 9m9-9a9 9 0 00-9-9m9 9H3m9 9a9 9 0 019-9m0 0a9 9 0 009-9m0 9V3m0 18v-18m-12 6v-3m0 0a3 3 0 106 0v3m-6 0a3 3 0 116 0v3m0 0a3 3 0 106 0v3m-6 0v3a3 3 0 11-6 0v-3z" />
    </svg>
  ),
  shield: (
    <svg className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 3l7 3v5c0 4.5-3 8.5-7 10-4-1.5-7-5.5-7-10V6l7-3z" />
    </svg>
  ),
  briefcase: (
    <svg className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="3" y="7" width="18" height="13" rx="2" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M8 7V5a2 2 0 012-2h4a2 2 0 012 2v2M3 13h18" />
    </svg>
  ),
  target: (
    <svg className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 6V4m0 2a2 2 0 110 4m0-4a2 2 0 100 4m-6 4a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4m6 6v2m-6-4h2m-6 4h2m-6 4v2m0-6h2m-6 4h2m-6 4v2m0-6h2m-6 4h2" />
    </svg>
  ),
  gift: (
    <svg className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 7v8M12 17.5V20M12 7.5V5M16 7h-8M4 15v3a2 2 0 002 2h12a2 2 0 002-2v-3M4 7h16" />
    </svg>
  ),
};

const CATEGORY_BY_ID: Record<string, TagCategory> = Object.fromEntries(
  TAG_CATEGORIES.map((cat) => [cat.id, cat]),
);

const ROLE_LABELS: Record<RoleCategory, string> = {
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

const REGION_LABELS: Record<Region, string> = {
  global: "Anywhere (Global)",
  us: "US / N. America (PST-EST)",
  eu: "EU / UK / EMEA (CET/GMT)",
  india: "India (IST)",
  apac: "APAC",
  latam: "LATAM",
  other: "Other",
};

const REGION_TZ: Record<Region, string> = {
  global: "UTC",
  us: "PST–EST",
  eu: "CET/GMT",
  india: "IST",
  apac: "SGT/AEST",
  latam: "BRT/ART",
  other: "Other",
};

const EXPERIENCE_LABELS: Record<ExperienceFilter, string> = {
  beginner: "0 yrs (Fresher & Intern)",
  internship: "Internship",
  fresher: "0 yrs / Fresher",
  entry: "0-1 yrs / Entry",
  junior_mid: "1-3 yrs",
  mid: "3-5 yrs",
  senior: "5+ yrs / Senior",
  unspecified: "Unspecified",
};

const pillIdle =
  "inline-flex h-6 items-center justify-between rounded border border-hairline bg-surface-2 px-2 py-0.5 text-[11px] font-mono text-body transition-colors hover:bg-surface-hover";
const pillActive =
  "inline-flex h-6 items-center justify-between rounded border border-accent bg-accent-soft px-2 py-0.5 text-[11px] font-mono text-accent";
const pillExclude =
  "inline-flex h-6 items-center justify-between rounded border border-danger bg-surface-2 px-2 py-0.5 text-[11px] font-mono text-danger";

const attrPillIdle =
  "inline-flex h-6 items-center justify-between rounded border border-hairline bg-surface-2 px-2 py-0.5 text-[11px] font-mono text-body transition-colors hover:bg-surface-hover";
const attrPillActive =
  "inline-flex h-6 items-center justify-between rounded border border-accent bg-accent-soft px-2 py-0.5 text-[11px] font-mono text-accent";

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function renderFacetCount(loaded: boolean, count: number) {
  if (!loaded) {
    return (
      <span aria-hidden="true" className="inline-block animate-pulse text-[10px] text-muted">
        —
      </span>
    );
  }
  return (
    <span className="tabular-nums text-[10px] text-muted">
      {count.toLocaleString("en-US")}
    </span>
  );
}

export function SuperDetailedTagsModal({
  open,
  onClose,
  onApply,
  facets,
  currentFilters,
  sort,
  useInterests,
  initialTags,
  initialExcludeTags,
  initialTagMode,
  initialTotal,
  applyLabel,
  hideMatchMode = false,
}: SuperDetailedTagsModalProps) {
  const searchRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const facetsLoaded = facets !== null;
  const [include, setInclude] = useState<string[]>(initialTags);
  const [exclude, setExclude] = useState<string[]>(initialExcludeTags);
  const [mode, setMode] = useState<"include" | "exclude">("include");
  const [tagMode, setTagMode] = useState<"all" | "any">(initialTagMode);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("all");
  const [hideEmpty, setHideEmpty] = useState(false);
  const [view, setView] = useState<"tags" | "roles" | "regions" | "experience">("tags");
  const [liveCount, setLiveCount] = useState<number | null>(null);
  const [isCounting, setIsCounting] = useState(false);

  const initialRoles = useMemo<RoleCategory[]>(() => {
    if (currentFilters.roles?.length) {
      return [...currentFilters.roles];
    }
    if (currentFilters.role) {
      return [currentFilters.role];
    }
    return [];
  }, [currentFilters.roles, currentFilters.role]);
  const initialRegions = useMemo<Region[]>(() => {
    if (currentFilters.regions?.length) {
      return [...currentFilters.regions];
    }
    if (currentFilters.region) {
      return [currentFilters.region];
    }
    return [];
  }, [currentFilters.regions, currentFilters.region]);
  const initialExps = useMemo<ExperienceFilter[]>(() => {
    if (currentFilters.exps?.length) {
      return [...currentFilters.exps];
    }
    if (currentFilters.exp) {
      return [currentFilters.exp];
    }
    return [];
  }, [currentFilters.exps, currentFilters.exp]);

  const [draftRoles, setDraftRoles] = useState<RoleCategory[]>(initialRoles);
  const [draftRegions, setDraftRegions] = useState<Region[]>(initialRegions);
  const [draftExps, setDraftExps] = useState<ExperienceFilter[]>(initialExps);

  const extraTags = useMemo(() => {
    const counts = facets?.tagCounts ?? {};
    return Object.keys(counts)
      .filter((tag) => !TAG_SET.has(tag))
      .sort((a, b) => (counts[b] ?? 0) - (counts[a] ?? 0) || a.localeCompare(b));
  }, [facets]);

  const catalog = useMemo(() => {
    const all = [
      ...TAG_CATEGORIES.flatMap((cat) => cat.tags),
      ...extraTags,
    ];
    return Array.from(new Set(all));
  }, [extraTags]);

  const categoryCounts = useMemo(() => {
    return Object.fromEntries(
      TAG_CATEGORIES.map((cat) => [
        cat.id,
        {
          inc: cat.tags.filter((tag) => include.includes(tag)).length,
          exc: cat.tags.filter((tag) => exclude.includes(tag)).length,
        },
      ]),
    );
  }, [include, exclude]);

  const roleCount = useCallback(
    (role: RoleCategory) =>
      facets?.roleCategories?.find((entry) => entry.value === role)?.count ?? 0,
    [facets],
  );
  const regionCount = useCallback(
    (region: Region) =>
      facets?.regions?.find((entry) => entry.value === region)?.count ?? 0,
    [facets],
  );
  const expCount = useCallback(
    (exp: ExperienceFilter) =>
      facets?.experienceLevels?.find((entry) => entry.value === exp)?.count ?? 0,
    [facets],
  );

  const searchLower = useMemo(() => search.trim().toLowerCase(), [search]);

  const matchedRoles = useMemo(() => {
    if (!searchLower) {
      return [];
    }
    return ROLE_CATEGORIES.filter(
      (role) =>
        role.includes(searchLower) ||
        ROLE_LABELS[role].toLowerCase().includes(searchLower),
    );
  }, [searchLower]);

  const matchedRegions = useMemo(() => {
    if (!searchLower) {
      return [];
    }
    return REGIONS.filter(
      (region) =>
        region.includes(searchLower) ||
        REGION_LABELS[region].toLowerCase().includes(searchLower) ||
        REGION_TZ[region].toLowerCase().includes(searchLower),
    );
  }, [searchLower]);

  const matchedExps = useMemo(() => {
    if (!searchLower) {
      return [];
    }
    return EXP_FILTERS.filter(
      (exp) =>
        exp.includes(searchLower) ||
        EXPERIENCE_LABELS[exp].toLowerCase().includes(searchLower),
    );
  }, [searchLower]);

  const filteredTags = useMemo(() => {
    const base = searchLower
      ? catalog
      : category === "all"
        ? catalog
        : category === "other"
          ? extraTags
          : (CATEGORY_BY_ID[category]?.tags ?? []);
    if (!searchLower) {
      return base;
    }
    return base.filter((tag) => {
      const label = formatTagLabel(tag).toLowerCase();
      return tag.includes(searchLower) || label.includes(searchLower);
    });
  }, [search, category, catalog, extraTags]);

  const visibleTags = useMemo(
    () => filteredTags.filter((tag) => !hideEmpty || ((facets?.tagCounts[tag] ?? 0) > 0)),
    [filteredTags, hideEmpty, facets],
  );

  const buildNextFilters = useMemo((): RadarFilters => ({
    ...currentFilters,
    tags: include,
    excludeTags: exclude.length > 0 ? exclude : undefined,
    tagMode,
    role: draftRoles.length === 1 ? draftRoles[0] : "",
    roles: draftRoles.length > 1 ? draftRoles : undefined,
    region: draftRegions.length === 1 ? draftRegions[0] : "",
    regions: draftRegions.length > 1 ? draftRegions : undefined,
    exp: draftExps.length === 1 ? draftExps[0] : "",
    exps: draftExps.length > 1 ? draftExps : undefined,
  }), [currentFilters, include, exclude, tagMode, draftRoles, draftRegions, draftExps]);

  useEffect(() => {
    if (!open) {
      return;
    }
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    searchRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key === "Tab") {
        const container = dialogRef.current;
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

  useEffect(() => {
    if (!open) {
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const params = radarFiltersToSearchParams(buildNextFilters);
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
  }, [open, buildNextFilters, sort, useInterests]);

  const toggleInclude = useCallback((tag: string) => {
    setExclude((prev) => prev.filter((item) => item !== tag));
    setInclude((prev) =>
      prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag],
    );
  }, []);

  const toggleExclude = useCallback((tag: string) => {
    setInclude((prev) => prev.filter((item) => item !== tag));
    setExclude((prev) =>
      prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag],
    );
  }, []);

  const toggleRole = useCallback((role: RoleCategory) => {
    setDraftRoles((prev) =>
      prev.includes(role) ? prev.filter((item) => item !== role) : [...prev, role],
    );
  }, []);

  const toggleRegion = useCallback((region: Region) => {
    setDraftRegions((prev) =>
      prev.includes(region) ? prev.filter((item) => item !== region) : [...prev, region],
    );
  }, []);

  const toggleExp = useCallback((exp: ExperienceFilter) => {
    setDraftExps((prev) =>
      prev.includes(exp) ? prev.filter((item) => item !== exp) : [...prev, exp],
    );
  }, []);

  const onTagClick = useCallback(
    (tag: string) => {
      if (mode === "include") {
        toggleInclude(tag);
      } else {
        toggleExclude(tag);
      }
    },
    [mode, toggleInclude, toggleExclude],
  );

  const onTagRightClick = useCallback(
    (event: React.MouseEvent, tag: string) => {
      event.preventDefault();
      toggleExclude(tag);
    },
    [toggleExclude],
  );

  const count = liveCount ?? initialTotal;

  const applyFilters = useCallback(() => {
    const next = buildNextFilters;
    onApply({
      tags: next.tags,
      excludeTags: next.excludeTags,
      tagMode: next.tagMode,
      role: next.role,
      roles: next.roles,
      region: next.region,
      regions: next.regions,
      exp: next.exp,
      exps: next.exps,
    });
  }, [buildNextFilters, onApply]);

  const clearAll = useCallback(() => {
    setInclude([]);
    setExclude([]);
    setDraftRoles([]);
    setDraftRegions([]);
    setDraftExps([]);
  }, []);

  if (!open) {
    return null;
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Super Detailed Tags"
      className="fixed inset-0 z-[60] flex items-center justify-center p-3 sm:p-6"
    >
      <div
        className="animate-modal-backdrop fixed inset-0 bg-surface/75 backdrop-blur-sm"
        onClick={onClose}
      />
      <div
        ref={dialogRef}
        className="animate-modal-panel relative z-10 flex h-[min(86vh,700px)] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-hairline-strong bg-surface-1 shadow-2xl"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-surface px-4 py-2.5">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-accent bg-accent-soft font-mono text-xs font-bold text-accent">
              #
            </span>
            <h2 className="text-sm font-semibold text-heading">Super Detailed Tags</h2>
            <span className="hidden font-mono text-[10px] text-muted sm:inline">
              Right-click any tag to exclude
            </span>
            <span className="font-mono text-[10px] text-muted sm:hidden">
              Use &minus; Without to exclude
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            {view === "tags" ? (
              <>
                <button
                  type="button"
                  aria-pressed={mode === "include"}
                  onClick={() => setMode("include")}
                  className={`h-7 rounded-md border px-2.5 font-mono text-[11px] transition-colors ${
                    mode === "include"
                      ? "border-accent bg-accent-soft text-accent"
                      : "border-hairline bg-surface-2 text-heading hover:bg-surface-hover"
                  }`}
                >
                  + With
                </button>
                <button
                  type="button"
                  aria-pressed={mode === "exclude"}
                  onClick={() => setMode("exclude")}
                  className={`h-7 rounded-md border px-2.5 font-mono text-[11px] transition-colors ${
                    mode === "exclude"
                      ? "border-danger bg-surface-2 text-danger"
                      : "border-hairline bg-surface-2 text-heading hover:bg-surface-hover"
                  }`}
                >
                  - Without
                </button>
              </>
            ) : (
              <span className="font-mono text-[10px] text-muted">
                Multi-select attribute
              </span>
            )}
            <button
              type="button"
              aria-label="Close tags modal"
              onClick={onClose}
              className="h-7 rounded-md border border-hairline bg-surface-2 px-2.5 font-mono text-[11px] text-muted hover:bg-surface-hover hover:text-heading"
            >
              Esc
            </button>
          </div>
        </div>

        <div className="border-b border-hairline bg-surface px-4 py-2">
          <div className="relative flex items-center">
            <input
              ref={searchRef}
              type="search"
              placeholder="Find a tag, role, region, or experience…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="h-8 w-full rounded-md border border-hairline bg-surface-1 px-3 text-xs text-heading outline-none placeholder:text-muted focus:border-accent"
            />
          </div>
        </div>

        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          <aside className="flex max-h-40 shrink-0 flex-row items-stretch overflow-x-auto border-b border-hairline bg-surface-2 sm:max-h-none sm:w-56 sm:flex-col sm:overflow-y-auto sm:border-b-0 sm:border-r">
            <div className="flex shrink-0 items-center whitespace-nowrap border-r border-hairline px-3 py-2 font-mono text-[10px] uppercase tracking-wide text-muted sm:w-full sm:border-b sm:border-r-0 sm:py-1.5">
              Job Attributes
            </div>
            <button
              key="roles"
              type="button"
              onClick={() => {
                setView("roles");
                setCategory("all");
                setSearch("");
              }}
              className={`flex shrink-0 items-center justify-between gap-2 border-r border-hairline px-3 py-2 text-left font-mono text-[11px] transition-colors sm:w-full sm:border-b sm:border-r-0 ${
                view === "roles" && !search.trim()
                  ? "bg-accent-soft text-accent"
                  : "text-heading hover:bg-surface-hover"
              }`}
            >
              <span>Roles</span>
              {draftRoles.length > 0 ? (
                <span className="tabular-nums text-accent">{draftRoles.length}</span>
              ) : null}
            </button>
            <button
              key="regions"
              type="button"
              onClick={() => {
                setView("regions");
                setCategory("all");
                setSearch("");
              }}
              className={`flex shrink-0 items-center justify-between gap-2 border-r border-hairline px-3 py-2 text-left font-mono text-[11px] transition-colors sm:w-full sm:border-b sm:border-r-0 ${
                view === "regions" && !search.trim()
                  ? "bg-accent-soft text-accent"
                  : "text-heading hover:bg-surface-hover"
              }`}
            >
              <span>Regions</span>
              {draftRegions.length > 0 ? (
                <span className="tabular-nums text-accent">{draftRegions.length}</span>
              ) : null}
            </button>
            <button
              key="experience"
              type="button"
              onClick={() => {
                setView("experience");
                setCategory("all");
                setSearch("");
              }}
              className={`flex shrink-0 items-center justify-between gap-2 border-r border-hairline px-3 py-2 text-left font-mono text-[11px] transition-colors sm:w-full sm:border-b sm:border-r-0 ${
                view === "experience" && !search.trim()
                  ? "bg-accent-soft text-accent"
                  : "text-heading hover:bg-surface-hover"
              }`}
            >
              <span>Experience</span>
              {draftExps.length > 0 ? (
                <span className="tabular-nums text-accent">{draftExps.length}</span>
              ) : null}
            </button>
            <div className="flex shrink-0 items-center whitespace-nowrap border-r border-hairline px-3 py-2 font-mono text-[10px] uppercase tracking-wide text-muted sm:mt-2 sm:w-full sm:border-b sm:border-r-0 sm:border-t sm:py-1.5">
              Tech &amp; Job Tags
            </div>
            <button
              type="button"
              onClick={() => {
                setView("tags");
                setCategory("all");
                setSearch("");
              }}
              className={`flex shrink-0 items-center justify-between gap-2 border-r border-hairline px-3 py-2 text-left font-mono text-[11px] transition-colors sm:w-full sm:border-b sm:border-r-0 ${
                category === "all" && !search.trim() && view === "tags"
                  ? "bg-accent-soft text-accent"
                  : "text-heading hover:bg-surface-hover"
              }`}
            >
              <span>All Tags</span>
              <span className="flex items-center gap-1 text-[10px] tabular-nums">
                {include.length > 0 ? (
                  <span className="text-accent">+{include.length}</span>
                ) : null}
                {exclude.length > 0 ? (
                  <span className="text-danger">-{exclude.length}</span>
                ) : null}
              </span>
            </button>
            {TAG_CATEGORIES.map((cat) => {
              const icon = TAG_ICONS[cat.iconKey];
              const counts = categoryCounts[cat.id];
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => {
                    setView("tags");
                    setCategory(cat.id);
                    setSearch("");
                  }}
                  className={`flex shrink-0 items-center justify-between gap-2 border-r border-hairline px-3 py-2 text-left font-mono text-[11px] transition-colors sm:w-full sm:border-b sm:border-r-0 ${
                    category === cat.id && !search.trim() && view === "tags"
                      ? "bg-accent-soft text-accent"
                      : "text-heading hover:bg-surface-hover"
                  }`}
                >
                  <span className="flex items-center gap-2">
                    {icon}
                    <span>{cat.label}</span>
                  </span>
                  <span className="flex items-center gap-1 text-[10px] tabular-nums">
                    {counts && counts.inc > 0 ? (
                      <span className="text-accent">+{counts.inc}</span>
                    ) : null}
                    {counts && counts.exc > 0 ? (
                      <span className="text-danger">-{counts.exc}</span>
                    ) : null}
                  </span>
                </button>
              );
            })}
            {extraTags.length > 0 ? (
              <button
                type="button"
                onClick={() => {
                  setView("tags");
                  setCategory("other");
                  setSearch("");
                }}
                className={`flex shrink-0 items-center justify-between gap-2 border-r border-hairline px-3 py-2 text-left font-mono text-[11px] transition-colors sm:w-full sm:border-b sm:border-r-0 ${
                  category === "other" && !search.trim() && view === "tags"
                    ? "bg-accent-soft text-accent"
                    : "text-heading hover:bg-surface-hover"
                }`}
              >
                <span>Other Discovered</span>
                <span className="text-[10px] tabular-nums text-muted">
                  {extraTags.length}
                </span>
              </button>
            ) : null}
          </aside>

          <section className="flex-1 overflow-y-auto p-3 sm:p-4">
            {searchLower ? (
              <>
                {(matchedRoles.length + matchedRegions.length + matchedExps.length) > 0 && (
                  <div className="mb-2">
                    <span className="block mb-1.5 font-mono text-[10px] uppercase tracking-wide text-muted">
                      Matching Roles / Regions / Experience
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {matchedRoles.map((role) => {
                        const checked = draftRoles.includes(role);
                        const jobCount = roleCount(role);
                        return (
                          <button
                            key={role}
                            type="button"
                            aria-pressed={checked}
                            onClick={() => toggleRole(role)}
                            className={checked
                              ? attrPillActive
                              : jobCount === 0
                                ? `${attrPillIdle} opacity-60`
                                : attrPillIdle}
                          >
                            <span className="truncate">
                              Role: {ROLE_LABELS[role]}
                            </span>
                            {renderFacetCount(facetsLoaded, jobCount)}
                          </button>
                        );
                      })}
                      {matchedRegions.map((region) => {
                        const checked = draftRegions.includes(region);
                        const jobCount = regionCount(region);
                        return (
                          <button
                            key={region}
                            type="button"
                            aria-pressed={checked}
                            onClick={() => toggleRegion(region)}
                            className={checked
                              ? attrPillActive
                              : facetsLoaded && jobCount === 0
                                ? `${attrPillIdle} opacity-60`
                                : attrPillIdle}
                          >
                            <span className="truncate">
                              Region: {REGION_LABELS[region]}
                            </span>
                            {renderFacetCount(facetsLoaded, jobCount)}
                          </button>
                        );
                      })}
                      {matchedExps.map((exp) => {
                        const checked = draftExps.includes(exp);
                        const jobCount = expCount(exp);
                        return (
                          <button
                            key={exp}
                            type="button"
                            aria-pressed={checked}
                            onClick={() => toggleExp(exp)}
                            className={checked
                              ? attrPillActive
                              : facetsLoaded && jobCount === 0
                                ? `${attrPillIdle} opacity-60`
                                : attrPillIdle}
                          >
                            <span className="truncate">
                              Exp: {EXPERIENCE_LABELS[exp]}
                            </span>
                            {renderFacetCount(facetsLoaded, jobCount)}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
                <div className="flex flex-wrap gap-1.5">
                  {visibleTags.map((tag) => {
                    const tagJobCount = facets?.tagCounts[tag] ?? 0;
                    const included = include.includes(tag);
                    const excluded = exclude.includes(tag);
                    return (
                      <button
                        key={tag}
                        type="button"
                        aria-pressed={included || excluded}
                        onClick={() => onTagClick(tag)}
                        onContextMenu={(event) => onTagRightClick(event, tag)}
                        className={`gap-2 ${
                          included
                            ? pillActive
                            : excluded
                              ? pillExclude
                              : facetsLoaded && tagJobCount === 0
                                ? `${pillIdle} opacity-60 hover:opacity-100`
                                : pillIdle
                        }`}
                      >
                        <span className="truncate">
                          {included ? "+ " : excluded ? "- " : ""}
                          {formatTagLabel(tag)}
                        </span>
                        {renderFacetCount(facetsLoaded, tagJobCount)}
                      </button>
                    );
                  })}
                  {visibleTags.length === 0 ? (
                    <p className="text-xs text-muted">No tags match your search.</p>
                  ) : null}
                </div>
              </>
            ) : view === "roles" ? (
              <div className="flex flex-wrap gap-1.5">
                {ROLE_CATEGORIES.map((role) => {
                  const checked = draftRoles.includes(role);
                  const jobCount = roleCount(role);
                  return (
                    <button
                      key={role}
                      type="button"
                      aria-pressed={checked}
                      onClick={() => toggleRole(role)}
                      className={checked
                        ? attrPillActive
                        : facetsLoaded && jobCount === 0
                          ? `${attrPillIdle} opacity-60`
                          : attrPillIdle}
                    >
                      <span className="truncate">{ROLE_LABELS[role]}</span>
                      {renderFacetCount(facetsLoaded, jobCount)}
                    </button>
                  );
                })}
                {!ROLE_CATEGORIES.length && (
                  <p className="text-xs text-muted">No roles available.</p>
                )}
              </div>
            ) : view === "regions" ? (
              <div className="flex flex-wrap gap-1.5">
                {REGIONS.map((region) => {
                  const checked = draftRegions.includes(region);
                  const jobCount = regionCount(region);
                  return (
                    <button
                      key={region}
                      type="button"
                      aria-pressed={checked}
                      onClick={() => toggleRegion(region)}
                      className={checked
                        ? attrPillActive
                        : facetsLoaded && jobCount === 0
                          ? `${attrPillIdle} opacity-60`
                          : attrPillIdle}
                    >
                      <span className="truncate">{REGION_LABELS[region]}</span>
                      {renderFacetCount(facetsLoaded, jobCount)}
                    </button>
                  );
                })}
                {!REGIONS.length && (
                  <p className="text-xs text-muted">No regions available.</p>
                )}
              </div>
            ) : view === "experience" ? (
              <div className="flex flex-wrap gap-1.5">
                {EXP_FILTERS.map((exp) => {
                  const checked = draftExps.includes(exp);
                  const jobCount = expCount(exp);
                  return (
                    <button
                      key={exp}
                      type="button"
                      aria-pressed={checked}
                      onClick={() => toggleExp(exp)}
                      className={checked
                        ? attrPillActive
                        : facetsLoaded && jobCount === 0
                          ? `${attrPillIdle} opacity-60`
                          : attrPillIdle}
                    >
                      <span className="truncate">{EXPERIENCE_LABELS[exp]}</span>
                      {exp !== "beginner" ? renderFacetCount(facetsLoaded, jobCount) : null}
                    </button>
                  );
                })}
                {!EXP_FILTERS.length && (
                  <p className="text-xs text-muted">No experience levels available.</p>
                )}
              </div>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {visibleTags.map((tag) => {
                  const tagJobCount = facets?.tagCounts[tag] ?? 0;
                  const included = include.includes(tag);
                  const excluded = exclude.includes(tag);
                  return (
                    <button
                      key={tag}
                      type="button"
                      aria-pressed={included || excluded}
                      onClick={() => onTagClick(tag)}
                      onContextMenu={(event) => onTagRightClick(event, tag)}
                      className={`gap-2 ${
                        included
                          ? pillActive
                          : excluded
                            ? pillExclude
                            : facetsLoaded && tagJobCount === 0
                              ? `${pillIdle} opacity-60 hover:opacity-100`
                              : pillIdle
                      }`}
                    >
                      <span className="truncate">
                        {included ? "+ " : excluded ? "- " : ""}
                        {formatTagLabel(tag)}
                      </span>
                      {renderFacetCount(facetsLoaded, tagJobCount)}
                    </button>
                  );
                })}
                {visibleTags.length === 0 ? (
                  <p className="text-xs text-muted">No tags match your search.</p>
                ) : null}
              </div>
            )}
          </section>
        </div>

        <div className="border-t border-hairline bg-surface px-4 py-2.5">
          {include.length > 0 || exclude.length > 0 || draftRoles.length > 0 || draftRegions.length > 0 || draftExps.length > 0 ? (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {include.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1 rounded border border-accent bg-accent-soft px-2 py-0.5 font-mono text-[11px] text-accent"
                >
                  +{formatTagLabel(tag)}
                  <button
                    type="button"
                    onClick={() => setInclude((prev) => prev.filter((item) => item !== tag))}
                    className="ml-0.5 flex h-4 w-4 items-center justify-center rounded text-[11px] text-accent hover:bg-surface-hover"
                    aria-label={`Remove ${tag}`}
                  >
                    ×
                  </button>
                </span>
              ))}
              {exclude.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1 rounded border border-danger bg-surface-2 px-2 py-0.5 font-mono text-[11px] text-danger"
                >
                  -{formatTagLabel(tag)}
                  <button
                    type="button"
                    onClick={() => setExclude((prev) => prev.filter((item) => item !== tag))}
                    className="ml-0.5 flex h-4 w-4 items-center justify-center rounded text-[11px] text-danger hover:bg-surface-hover"
                    aria-label={`Remove ${tag}`}
                  >
                    ×
                  </button>
                </span>
              ))}
              {draftRoles.map((role) => (
                <span
                  key={role}
                  className="inline-flex items-center gap-1 rounded border border-accent bg-accent-soft px-2 py-0.5 font-mono text-[11px] text-accent"
                >
                  Role: {ROLE_LABELS[role]}
                  <button
                    type="button"
                    onClick={() => setDraftRoles((prev) => prev.filter((item) => item !== role))}
                    className="ml-0.5 flex h-4 w-4 items-center justify-center rounded text-[11px] text-accent hover:bg-surface-hover"
                    aria-label={`Remove role ${ROLE_LABELS[role]}`}
                  >
                    ×
                  </button>
                </span>
              ))}
              {draftRegions.map((region) => (
                <span
                  key={region}
                  className="inline-flex items-center gap-1 rounded border border-accent bg-accent-soft px-2 py-0.5 font-mono text-[11px] text-accent"
                >
                  Region: {REGION_LABELS[region]}
                  <button
                    type="button"
                    onClick={() => setDraftRegions((prev) => prev.filter((item) => item !== region))}
                    className="ml-0.5 flex h-4 w-4 items-center justify-center rounded text-[11px] text-accent hover:bg-surface-hover"
                    aria-label={`Remove region ${REGION_LABELS[region]}`}
                  >
                    ×
                  </button>
                </span>
              ))}
              {draftExps.map((exp) => (
                <span
                  key={exp}
                  className="inline-flex items-center gap-1 rounded border border-accent bg-accent-soft px-2 py-0.5 font-mono text-[11px] text-accent"
                >
                  Exp: {EXPERIENCE_LABELS[exp]}
                  <button
                    type="button"
                    onClick={() => setDraftExps((prev) => prev.filter((item) => item !== exp))}
                    className="ml-0.5 flex h-4 w-4 items-center justify-center rounded text-[11px] text-accent hover:bg-surface-hover"
                    aria-label={`Remove experience ${EXPERIENCE_LABELS[exp]}`}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2.5">
              {!hideMatchMode && (
                <select
                  aria-label="Tag match mode"
                  value={tagMode}
                  onChange={(event) => setTagMode(event.target.value as "all" | "any")}
                  className="h-7 rounded-md border border-hairline bg-surface-1 px-2 font-mono text-[11px] text-heading outline-none focus:border-accent"
                >
                  <option value="all">Match ALL (AND)</option>
                  <option value="any">Match ANY (OR)</option>
                </select>
              )}
              <label className="flex cursor-pointer items-center gap-1.5 font-mono text-[11px] text-body">
                <input
                  type="checkbox"
                  checked={hideEmpty}
                  onChange={() => setHideEmpty((prev) => !prev)}
                  className="peer sr-only"
                />
                <span className="inline-flex h-7 items-center rounded-md border border-hairline bg-surface-1 px-2.5 text-[11px] text-muted transition-colors peer-checked:border-accent peer-checked:bg-accent-soft peer-checked:text-accent">
                  Hide empty tags
                </span>
              </label>
              {include.length > 0 || exclude.length > 0 || draftRoles.length > 0 || draftRegions.length > 0 || draftExps.length > 0 ? (
                <button
                  type="button"
                  onClick={clearAll}
                  className="h-7 rounded-md border border-hairline bg-surface-1 px-2.5 font-mono text-[11px] text-heading hover:bg-surface-hover"
                >
                  Clear all
                </button>
              ) : null}
            </div>
            <button
              type="button"
              onClick={applyFilters}
              aria-live="polite"
              className="h-7 rounded-md border border-accent bg-accent px-3 font-mono text-[11px] font-medium tabular-nums text-accent-fg transition-opacity hover:opacity-90"
            >
              {isCounting
                ? "Counting…"
                : applyLabel ??
                  (facetsLoaded || liveCount !== null || initialTotal > 0
                    ? `✓ Show ${count.toLocaleString("en-US")} jobs`
                    : "✓ Show — jobs")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
