import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { Form, Link, useNavigate } from "react-router";
import type { JobFacets } from "../db/queries";
import {
  EXP_FILTERS,
  FRESHNESS_DAYS,
  REGIONS,
  ROLE_CATEGORIES,
  WORK_MODES,
  type SortOrder,
} from "../lib/validation";
import type { RadarFilters } from "../lib/radars";
import { radarFiltersToSearchParams } from "../lib/radars";
import { AdvancedFiltersDrawer } from "./AdvancedFiltersDrawer";
import { SuperDetailedTagsModal } from "./SuperDetailedTagsModal";
import type { ParsedNaturalLanguageQuery } from "../lib/nlQuery";

interface FilterBarProps {
  filters: RadarFilters;
  showReset: boolean;
  searchInputRef: RefObject<HTMLInputElement | null>;
  sort: SortOrder;
  signedIn: boolean;
  hasInterests: boolean;
  useInterests: boolean;
  interestSummary: string | null;
  facets: JobFacets | null;
  loadFacets: () => void;
  initialTotal: number;
  parsedQuery?: ParsedNaturalLanguageQuery | null;
  nl?: boolean;
}

export const MODE_LABELS: Record<string, string> = {
  remote: "Remote",
  hybrid: "Hybrid",
  onsite: "Onsite",
  unknown: "Unknown",
};

export const ROLE_LABELS: Record<string, string> = {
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

export const REGION_LABELS: Record<string, string> = {
  global: "Anywhere (Global)",
  us: "US / N. America (PST-EST)",
  eu: "EU / UK / EMEA (CET/GMT)",
  india: "India (IST)",
  apac: "APAC",
  latam: "LATAM",
  other: "Other",
};

export const EXPERIENCE_LABELS: Record<string, string> = {
  beginner: "0 yrs (Fresher & Intern)",
  internship: "Internship",
  fresher: "0 yrs / Fresher",
  entry: "0-1 yrs / Entry",
  junior_mid: "1-3 yrs",
  mid: "3-5 yrs",
  senior: "5+ yrs / Senior",
  unspecified: "Unspecified",
};

const QUICK_TAGS = [
  "typescript",
  "react",
  "rust",
  "python",
  "go",
  "kubernetes",
  "aws",
  "nodejs",
] as const;

const QUICK_TAG_SET = new Set<string>(QUICK_TAGS);

const pillClass =
  "inline-flex h-7 items-center rounded-md border px-2 font-mono text-[11px] transition-colors";
const pillIdle =
  "border-hairline bg-surface-1 text-muted hover:bg-surface-hover hover:text-heading";
const pillActive = "border-accent bg-accent-soft text-accent";

const fieldClass =
  "h-8 rounded-md border border-hairline bg-surface-1 px-2 text-xs text-heading outline-none focus:border-accent";

export function FilterBar({
  filters,
  showReset,
  searchInputRef,
  sort,
  signedIn,
  hasInterests,
  useInterests,
  interestSummary,
  facets,
  loadFacets,
  initialTotal,
  parsedQuery,
  nl,
}: FilterBarProps) {
  const navigate = useNavigate();
  const formRef = useRef<HTMLFormElement>(null);
  const tagsInputRef = useRef<HTMLInputElement>(null);
  const excludeTagsInputRef = useRef<HTMLInputElement>(null);
  const modesInputRef = useRef<HTMLInputElement>(null);
  const rolesInputRef = useRef<HTMLInputElement>(null);
  const regionsInputRef = useRef<HTMLInputElement>(null);
  const expsInputRef = useRef<HTMLInputElement>(null);
  const [selectedTags, setSelectedTags] = useState<string[]>(filters.tags);
  const [drawerExcludeTags, setDrawerExcludeTags] = useState<string[]>(
    filters.excludeTags ?? [],
  );
  const [searchValue, setSearchValue] = useState(filters.q);
  const [searchFocused, setSearchFocused] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);

  const hasMultiRoles = Boolean(filters.roles && filters.roles.length > 1);
  const hasMultiRegions = Boolean(filters.regions && filters.regions.length > 1);
  const hasMultiExps = Boolean(filters.exps && filters.exps.length > 1);
  const hasMultiModes = Boolean(filters.modes && filters.modes.length > 1);

  useEffect(() => {
    setSearchValue(filters.q);
  }, [filters.q]);

  const tagsKey = filters.tags.join(",");
  const excludeKey = (filters.excludeTags ?? []).join(",");
  const signature = [
    filters.q,
    filters.mode,
    filters.role,
    filters.region,
    filters.exp,
    tagsKey,
    excludeKey,
    filters.days ?? "",
    filters.salaryOnly ? "1" : "0",
    filters.modes?.join(",") ?? "",
    filters.roles?.join(",") ?? "",
    filters.regions?.join(",") ?? "",
    filters.exps?.join(",") ?? "",
    filters.sources?.join(",") ?? "",
    filters.tagMode ?? "",
    String(filters.minSalary ?? 0),
    (filters.queries ?? []).join(","),
    (filters.locations ?? []).join(","),
    String(filters.minMatchScore ?? ""),
    filters.eligibleCountry ?? "",
    filters.geoMode ?? "",
    (filters.excludeTerms ?? []).join(","),
    nl ? "1" : "0",
    sort,
    useInterests ? "1" : "0",
  ].join("|");

  useEffect(() => {
    setSelectedTags(filters.tags);
    setDrawerExcludeTags(filters.excludeTags ?? []);
    if (tagsInputRef.current) {
      tagsInputRef.current.value = filters.tags.join(",");
    }
    if (excludeTagsInputRef.current) {
      excludeTagsInputRef.current.value = (filters.excludeTags ?? []).join(",");
    }
  }, [filters.tags, tagsKey, filters.excludeTags, excludeKey]);

  const advancedCount = useMemo(
    () => [
      filters.modes?.length ?? 0,
      filters.roles?.length ?? 0,
      filters.regions?.length ?? 0,
      filters.exps?.length ?? 0,
      filters.sources?.length ?? 0,
      filters.excludeTags?.length ?? 0,
      filters.tagMode === "any" ? 1 : 0,
      filters.minSalary != null && filters.minSalary > 0 ? 1 : 0,
      filters.queries?.length ?? 0,
      filters.locations?.length ?? 0,
      filters.minMatchScore != null && filters.minMatchScore > 0 ? 1 : 0,
    ].filter((count) => count > 0).length,
    [
      filters.modes,
      filters.roles,
      filters.regions,
      filters.exps,
      filters.sources,
      filters.excludeTags,
      filters.tagMode,
      filters.minSalary,
      filters.queries,
      filters.locations,
      filters.minMatchScore,
    ],
  );

  const submit = () => {
    formRef.current?.requestSubmit();
  };

  const toggleTag = (tag: string) => {
    const next = selectedTags.includes(tag)
      ? selectedTags.filter((entry) => entry !== tag)
      : [...selectedTags, tag];
    setSelectedTags(next);
    if (tagsInputRef.current) {
      tagsInputRef.current.value = next.join(",");
    }
    submit();
  };

  const removeDrawerExcludeTag = (tag: string) => {
    const next = drawerExcludeTags.filter((entry) => entry !== tag);
    setDrawerExcludeTags(next);
    if (excludeTagsInputRef.current) {
      excludeTagsInputRef.current.value = next.join(",");
    }
    submit();
  };

  const openDrawer = useCallback(() => {
    loadFacets();
    setDrawerOpen(true);
  }, [loadFacets]);

  const openModal = useCallback(() => {
    loadFacets();
    setModalOpen(true);
  }, [loadFacets]);

  const navigateWithFilters = useCallback(
    (next: RadarFilters) => {
      const params = radarFiltersToSearchParams(next);
      if (sort !== "remote_first") {
        params.set("sort", sort);
      }
      if (useInterests) {
        params.set("interests", "1");
      }
      if (nl) {
        params.set("nl", "1");
      }
      const query = params.toString();
      navigate(query ? `/?${query}` : "/");
    },
    [navigate, nl, sort, useInterests],
  );

  const applyDrawer = useCallback(
    (next: RadarFilters) => {
      navigateWithFilters(next);
      setDrawerOpen(false);
    },
    [navigateWithFilters],
  );

  const applyModal = useCallback(
    (next: Pick<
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
    >) => {
      const merged: RadarFilters = {
        ...filters,
        tags: next.tags,
        excludeTags: next.excludeTags,
        tagMode: next.tagMode,
        role: next.role,
        roles: next.roles,
        region: next.region,
        regions: next.regions,
        exp: next.exp,
        exps: next.exps,
      };
      navigateWithFilters(merged);
      setModalOpen(false);
    },
    [filters, navigateWithFilters],
  );

  const extraIncludeTags = selectedTags.filter((tag) => !QUICK_TAG_SET.has(tag));

  const activeChips = useMemo(() => {
    const chips: Array<{ key: string; label: string; removeLabel: string; onRemove: () => void }> = [];
    if (hasMultiModes) {
      for (const mode of filters.modes ?? []) {
        chips.push({
          key: `mode:${mode}`,
          label: `Mode: ${MODE_LABELS[mode] ?? mode}`,
          removeLabel: `Remove mode ${MODE_LABELS[mode] ?? mode}`,
          onRemove: () => {
            const next = (filters.modes ?? []).filter((entry) => entry !== mode);
            navigateWithFilters({
              ...filters,
              mode: next.length === 1 ? next[0] : "",
              modes: next.length > 1 ? next : undefined,
            });
          },
        });
      }
    }
    if (hasMultiRoles) {
      for (const role of filters.roles ?? []) {
        chips.push({
          key: `role:${role}`,
          label: `Role: ${ROLE_LABELS[role] ?? role}`,
          removeLabel: `Remove role ${ROLE_LABELS[role] ?? role}`,
          onRemove: () => {
            const next = (filters.roles ?? []).filter((entry) => entry !== role);
            navigateWithFilters({
              ...filters,
              role: next.length === 1 ? next[0] : "",
              roles: next.length > 1 ? next : undefined,
            });
          },
        });
      }
    }
    if (hasMultiRegions) {
      for (const region of filters.regions ?? []) {
        chips.push({
          key: `region:${region}`,
          label: `Region: ${REGION_LABELS[region] ?? region}`,
          removeLabel: `Remove region ${REGION_LABELS[region] ?? region}`,
          onRemove: () => {
            const next = (filters.regions ?? []).filter((entry) => entry !== region);
            navigateWithFilters({
              ...filters,
              region: next.length === 1 ? next[0] : "",
              regions: next.length > 1 ? next : undefined,
            });
          },
        });
      }
    }
    if (hasMultiExps) {
      for (const exp of filters.exps ?? []) {
        chips.push({
          key: `exp:${exp}`,
          label: `Exp: ${EXPERIENCE_LABELS[exp] ?? exp}`,
          removeLabel: `Remove experience ${EXPERIENCE_LABELS[exp] ?? exp}`,
          onRemove: () => {
            const next = (filters.exps ?? []).filter((entry) => entry !== exp);
            navigateWithFilters({
              ...filters,
              exp: next.length === 1 ? next[0] : "",
              exps: next.length > 1 ? next : undefined,
            });
          },
        });
      }
    }
    for (const source of filters.sources ?? []) {
      chips.push({
        key: `source:${source}`,
        label: `Source: ${source}`,
        removeLabel: `Remove source ${source}`,
        onRemove: () => {
          const next = (filters.sources ?? []).filter((entry) => entry !== source);
          navigateWithFilters({
            ...filters,
            sources: next.length > 0 ? next : undefined,
          });
        },
      });
    }
    if (filters.minSalary != null && filters.minSalary > 0) {
      chips.push({
        key: "minSalary",
        label: `Min salary: $${filters.minSalary.toLocaleString("en-US")}`,
        removeLabel: "Remove minimum salary",
        onRemove: () => navigateWithFilters({ ...filters, minSalary: undefined }),
      });
    }
    for (const query of filters.queries ?? []) {
      chips.push({
        key: `query:${query}`,
        label: `Query: ${query}`,
        removeLabel: `Remove query ${query}`,
        onRemove: () => {
          const next = (filters.queries ?? []).filter((entry) => entry !== query);
          navigateWithFilters({ ...filters, queries: next });
        },
      });
    }
    for (const loc of filters.locations ?? []) {
      chips.push({
        key: `location:${loc}`,
        label: `Location: ${loc}`,
        removeLabel: `Remove location ${loc}`,
        onRemove: () => {
          const next = (filters.locations ?? []).filter((entry) => entry !== loc);
          navigateWithFilters({ ...filters, locations: next });
        },
      });
    }
    if (filters.minMatchScore != null && filters.minMatchScore > 0) {
      chips.push({
        key: "minMatchScore",
        label: `Min match: ${filters.minMatchScore}%`,
        removeLabel: "Remove minimum match score",
        onRemove: () => navigateWithFilters({ ...filters, minMatchScore: undefined }),
      });
    }
    if (filters.eligibleCountry) {
      chips.push({
        key: "country",
        label: `Country: ${filters.eligibleCountry}`,
        removeLabel: `Remove country ${filters.eligibleCountry}`,
        onRemove: () => navigateWithFilters({ ...filters, eligibleCountry: undefined }),
      });
    }
    if (filters.geoMode) {
      chips.push({
        key: "geoMode",
        label: `Geo: ${filters.geoMode === "confirmed" ? "Confirmed" : "Include uncertain"}`,
        removeLabel: "Remove geo mode",
        onRemove: () => navigateWithFilters({ ...filters, geoMode: undefined }),
      });
    }
    for (const term of filters.excludeTerms ?? []) {
      chips.push({
        key: `excludeTerm:${term}`,
        label: `Exclude: ${term}`,
        removeLabel: `Remove excluded term ${term}`,
        onRemove: () => {
          const next = (filters.excludeTerms ?? []).filter((entry) => entry !== term);
          navigateWithFilters({
            ...filters,
            excludeTerms: next.length > 0 ? next : undefined,
          });
        },
      });
    }
    return chips;
  }, [
    filters,
    hasMultiExps,
    hasMultiModes,
    hasMultiRegions,
    hasMultiRoles,
    navigateWithFilters,
  ]);

  const showSearchHints = !searchFocused && searchValue.length === 0;

  return (
    <>
      <Form
        key={signature}
        ref={formRef}
        method="get"
        action="/"
        className="mx-auto flex w-full max-w-[1600px] flex-col gap-2 border-b border-hairline px-3 py-2 sm:px-5"
      >
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[14rem] flex-1">
          <label className="sr-only" htmlFor="job-search">
            Search jobs
          </label>
          <input
            id="job-search"
            ref={searchInputRef}
            type="search"
            name="q"
            defaultValue={filters.q}
            onChange={(event) => setSearchValue(event.target.value)}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            placeholder="Search title, company, tags, description…"
            autoComplete="off"
            className="h-8 w-full rounded-md border border-hairline bg-surface-1 pl-2.5 pr-16 text-sm text-heading outline-none placeholder:text-muted focus:border-accent"
          />
          {showSearchHints ? (
            <span className="pointer-events-none absolute inset-y-0 right-2 flex items-center gap-1 font-mono text-[10px] text-muted">
              <kbd className="rounded border border-hairline bg-surface-2 px-1">
                /
              </kbd>
              <kbd className="rounded border border-hairline bg-surface-2 px-1">
                ⌘K
              </kbd>
            </span>
          ) : (
            <button
              type="submit"
              aria-label="Submit search"
              className="absolute inset-y-1 right-1 inline-flex items-center rounded border border-hairline bg-surface-2 px-1.5 font-mono text-[10px] text-heading hover:bg-surface-hover"
            >
              ↵
            </button>
          )}
        </div>

        <label className="cursor-pointer">
          <input
            type="checkbox"
            name="nl"
            value="1"
            defaultChecked={Boolean(nl)}
            onChange={submit}
            className="peer sr-only"
          />
          <span
            className={`${pillClass} ${nl ? pillActive : pillIdle} peer-checked:border-accent peer-checked:bg-accent-soft peer-checked:text-accent`}
          >
            Smart NL
          </span>
        </label>

        {signedIn && hasInterests ? (
          <label className="cursor-pointer">
            <input
              type="checkbox"
              name="interests"
              value="1"
              defaultChecked={useInterests}
              onChange={submit}
              className="peer sr-only"
            />
            <span
              className={`${pillClass} ${
                useInterests ? pillActive : pillIdle
              } peer-checked:border-accent peer-checked:bg-accent-soft peer-checked:text-accent`}
            >
              My Interests
            </span>
          </label>
        ) : signedIn && !hasInterests ? (
          <Link
            to="/profile#interests"
            prefetch="intent"
            className="inline-flex h-7 items-center rounded-md border border-hairline bg-surface-1 px-2.5 font-mono text-[11px] text-heading hover:bg-surface-hover"
          >
            Set interests
          </Link>
        ) : null}

        <div
          role="group"
          aria-label="Work mode"
          className="flex flex-wrap items-center gap-1"
        >
          <span className="font-mono text-[10px] uppercase tracking-wide text-muted">
            Mode
          </span>
          <label className="cursor-pointer">
            <input
              type="radio"
              name="mode"
              value=""
              defaultChecked={filters.mode === "" && !(filters.modes && filters.modes.length > 1)}
              onChange={() => {
                if (modesInputRef.current) modesInputRef.current.value = "";
                submit();
              }}
              className="peer sr-only"
            />
            <span className={`${pillClass} ${pillIdle} peer-checked:border-accent peer-checked:bg-accent-soft peer-checked:text-accent`}>
              Any
            </span>
          </label>
          {WORK_MODES.map((mode) => {
            const inMulti = Boolean(filters.modes && filters.modes.length > 1 && filters.modes.includes(mode));
            return (
              <label key={mode} className="cursor-pointer">
                <input
                  type="radio"
                  name="mode"
                  value={mode}
                  defaultChecked={filters.mode === mode}
                  onChange={() => {
                    if (modesInputRef.current) modesInputRef.current.value = "";
                    submit();
                  }}
                  className="peer sr-only"
                />
                <span
                  className={`${pillClass} ${inMulti ? pillActive : pillIdle} peer-checked:border-accent peer-checked:bg-accent-soft peer-checked:text-accent`}
                >
                  {MODE_LABELS[mode] ?? mode}
                </span>
              </label>
            );
          })}
        </div>

        <label className="flex items-center gap-1">
          <span className="font-mono text-[10px] uppercase tracking-wide text-muted">
            Role
          </span>
          <select
            name="role"
            defaultValue={hasMultiRoles ? "__multi__" : filters.role}
            onChange={() => {
              if (rolesInputRef.current) rolesInputRef.current.value = "";
              submit();
            }}
            className={fieldClass}
          >
            {hasMultiRoles ? (
              <option value="__multi__" disabled>
                Multiple ({filters.roles!.length})
              </option>
            ) : null}
            <option value="">Any</option>
            {ROLE_CATEGORIES.map((role) => (
              <option key={role} value={role}>
                {ROLE_LABELS[role] ?? role}
              </option>
            ))}
          </select>
        </label>

        <label className="flex items-center gap-1">
          <span className="font-mono text-[10px] uppercase tracking-wide text-muted">
            Region
          </span>
          <select
            name="region"
            defaultValue={hasMultiRegions ? "__multi__" : filters.region}
            onChange={() => {
              if (regionsInputRef.current) regionsInputRef.current.value = "";
              submit();
            }}
            className={fieldClass}
          >
            {hasMultiRegions ? (
              <option value="__multi__" disabled>
                Multiple ({filters.regions!.length})
              </option>
            ) : null}
            <option value="">Any</option>
            {REGIONS.map((region) => (
              <option key={region} value={region}>
                {REGION_LABELS[region] ?? region}
              </option>
            ))}
          </select>
        </label>

        <label className="flex items-center gap-1">
          <span className="font-mono text-[10px] uppercase tracking-wide text-muted">
            Exp
          </span>
          <select
            name="exp"
            aria-label="Experience"
            defaultValue={hasMultiExps ? "__multi__" : filters.exp}
            onChange={() => {
              if (expsInputRef.current) expsInputRef.current.value = "";
              submit();
            }}
            className={fieldClass}
          >
            {hasMultiExps ? (
              <option value="__multi__" disabled>
                Multiple ({filters.exps!.length})
              </option>
            ) : null}
            <option value="">Any experience</option>
            {EXP_FILTERS.map((exp) => (
              <option key={exp} value={exp}>
                {EXPERIENCE_LABELS[exp] ?? exp}
              </option>
            ))}
          </select>
        </label>
      </div>

      {activeChips.length > 0 ? (
        <div
          aria-label="Active filters"
          className="flex flex-wrap items-center gap-1.5"
        >
          {activeChips.map((chip) => (
            <span
              key={chip.key}
              className="inline-flex items-center gap-1 rounded border border-accent bg-accent-soft px-2 py-0.5 font-mono text-[11px] text-accent"
            >
              <span>{chip.label}</span>
              <button
                type="button"
                onClick={chip.onRemove}
                aria-label={chip.removeLabel}
                className="ml-0.5 flex h-4 w-4 items-center justify-center rounded border border-hairline bg-surface text-[10px] text-muted hover:bg-surface-hover hover:text-heading"
              >
                ×
              </button>
            </span>
          ))}
        </div>
      ) : null}

      {parsedQuery ? <ParsedQuerySummary parsedQuery={parsedQuery} /> : null}

      {useInterests && interestSummary ? (
        <div className="flex w-full flex-wrap items-center gap-2 rounded-md border border-hairline bg-surface-1 px-2 py-1.5 font-mono text-[11px] text-muted">
          <span>Active interests: {interestSummary}</span>
          <Link
            to="/profile#interests"
            prefetch="intent"
            className="inline-flex h-5 items-center rounded border border-hairline bg-surface-2 px-1.5 font-mono text-[10px] text-heading hover:bg-surface-hover"
          >
            Edit
          </Link>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div
          role="group"
          aria-label="Freshness"
          className="flex flex-wrap items-center gap-1"
        >
          <span className="font-mono text-[10px] uppercase tracking-wide text-muted">
            Fresh
          </span>
          <label className="cursor-pointer">
            <input
              type="radio"
              name="days"
              value=""
              defaultChecked={filters.days === null}
              onChange={submit}
              className="peer sr-only"
            />
            <span className={`${pillClass} ${pillIdle} peer-checked:border-accent peer-checked:bg-accent-soft peer-checked:text-accent`}>
              Any
            </span>
          </label>
          {FRESHNESS_DAYS.map((days) => (
            <label key={days} className="cursor-pointer">
              <input
                type="radio"
                name="days"
                value={days}
                defaultChecked={filters.days === days}
                onChange={submit}
                className="peer sr-only"
              />
              <span
                className={`${pillClass} ${pillIdle} peer-checked:border-accent peer-checked:bg-accent-soft peer-checked:text-accent`}
              >
                {days}d
              </span>
            </label>
          ))}
        </div>

        <div
          role="group"
          aria-label="Sort order"
          className="flex flex-wrap items-center gap-1"
        >
          <span className="font-mono text-[10px] uppercase tracking-wide text-muted">
            Sort
          </span>
          {[
            { value: "remote_first", label: "Remote First" },
            { value: "best_match", label: "Best Match" },
            { value: "newest", label: "Newest" },
            { value: "salary_desc", label: "Top Salary" },
          ].map(({ value, label }) => {
            const disabled = value === "best_match" && !signedIn;
            return (
              <label
                key={value}
                title={
                  disabled
                    ? "Sign in to rank jobs by Best Match against your profile"
                    : undefined
                }
                className={disabled ? "cursor-not-allowed" : "cursor-pointer"}
              >
                <input
                  type="radio"
                  name="sort"
                  value={value}
                  disabled={disabled}
                  defaultChecked={sort === value}
                  onChange={submit}
                  className="peer sr-only"
                />
                <span
                  className={`${pillClass} ${pillIdle} ${
                    disabled ? "opacity-50" : ""
                  } peer-checked:border-accent peer-checked:bg-accent-soft peer-checked:text-accent`}
                >
                  {label}
                </span>
              </label>
            );
          })}
        </div>

        <label className="flex cursor-pointer items-center gap-1.5">
          <input
            type="checkbox"
            name="salary"
            value="1"
            defaultChecked={filters.salaryOnly}
            onChange={submit}
            className="peer sr-only"
          />
          <span className={`${pillClass} ${pillIdle} peer-checked:border-accent peer-checked:bg-accent-soft peer-checked:text-accent`}>
            Salary only
          </span>
        </label>

        <div className="flex flex-wrap items-center gap-1">
          <span className="font-mono text-[10px] uppercase tracking-wide text-muted">
            Tags
          </span>
          <button
            type="button"
            onClick={openModal}
            className="h-7 rounded-md border border-hairline bg-surface-2 px-2 font-mono text-[11px] text-heading hover:bg-surface-hover"
          >
            # Super Detailed Tags
          </button>
          {QUICK_TAGS.map((tag) => {
            const active = selectedTags.includes(tag);
            return (
              <button
                key={tag}
                type="button"
                aria-pressed={active}
                onClick={() => toggleTag(tag)}
                className={`${pillClass} ${active ? pillActive : pillIdle}`}
              >
                {tag}
              </button>
            );
          })}
          {extraIncludeTags.map((tag) => (
            <span
              key={tag}
              className="inline-flex items-center gap-1 rounded border border-accent bg-accent-soft px-2 py-0.5 text-[11px] font-mono text-accent"
            >
              {tag}
              <button
                type="button"
                onClick={() => toggleTag(tag)}
                className="ml-1 flex h-4 w-4 items-center justify-center rounded border border-hairline bg-surface text-[10px] text-muted hover:bg-surface-hover"
                aria-label={`Remove ${tag}`}
              >
                ×
              </button>
            </span>
          ))}
          {drawerExcludeTags.map((tag) => (
            <span
              key={tag}
              className="inline-flex items-center gap-1 rounded border border-danger bg-surface-2 px-2 py-0.5 text-[11px] font-mono text-danger"
            >
              !{tag}
              <button
                type="button"
                onClick={() => removeDrawerExcludeTag(tag)}
                className="ml-1 flex h-4 w-4 items-center justify-center rounded border border-hairline bg-surface text-[10px] text-muted hover:bg-surface-hover"
                aria-label={`Remove exclusion ${tag}`}
              >
                ×
              </button>
            </span>
          ))}
        </div>

        <input
          ref={tagsInputRef}
          type="hidden"
          name="tags"
          defaultValue={filters.tags.join(",")}
        />
        {(filters.modes ?? []).length > 1 && (
          <input ref={modesInputRef} type="hidden" name="modes" defaultValue={filters.modes!.join(",")} />
        )}
        {(filters.roles ?? []).length > 1 && (
          <input ref={rolesInputRef} type="hidden" name="roles" defaultValue={filters.roles!.join(",")} />
        )}
        {(filters.regions ?? []).length > 1 && (
          <input ref={regionsInputRef} type="hidden" name="regions" defaultValue={filters.regions!.join(",")} />
        )}
        {(filters.exps ?? []).length > 1 && (
          <input ref={expsInputRef} type="hidden" name="exps" defaultValue={filters.exps!.join(",")} />
        )}
        {(filters.sources ?? []).length > 0 && (
          <input type="hidden" name="sources" value={filters.sources!.join(",")} />
        )}
        {drawerExcludeTags.length > 0 && (
          <input
            ref={excludeTagsInputRef}
            type="hidden"
            name="exclude_tags"
            defaultValue={drawerExcludeTags.join(",")}
          />
        )}
        {filters.tagMode === "any" && (
          <input type="hidden" name="tag_mode" value="any" />
        )}
        {filters.minSalary != null && filters.minSalary > 0 && (
          <input
            type="hidden"
            name="min_salary"
            value={String(filters.minSalary)}
          />
        )}
        {filters.queries && filters.queries.length > 0 && (
          <input
            type="hidden"
            name="queries"
            value={filters.queries.join(",")}
          />
        )}
        {filters.locations && filters.locations.length > 0 && (
          <input
            type="hidden"
            name="locations"
            value={filters.locations.join(",")}
          />
        )}
        {filters.minMatchScore != null && filters.minMatchScore > 0 && (
          <input
            type="hidden"
            name="min_match_score"
            value={String(filters.minMatchScore)}
          />
        )}
        {filters.eligibleCountry && (
          <input
            type="hidden"
            name="country"
            value={filters.eligibleCountry}
          />
        )}
        {filters.geoMode && (
          <input
            type="hidden"
            name="geo_mode"
            value={filters.geoMode}
          />
        )}
        {filters.excludeTerms && filters.excludeTerms.length > 0 && (
          <input
            type="hidden"
            name="exclude_terms"
            value={filters.excludeTerms.join(",")}
          />
        )}

        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            onClick={openDrawer}
            className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 font-mono text-[11px] transition-colors ${
              advancedCount > 0
                ? "border-accent bg-accent-soft text-accent"
                : "border-hairline bg-surface-1 text-heading hover:bg-surface-hover"
            }`}
          >
            <span>Filters</span>
            {advancedCount > 0 ? (
              <span className="inline-flex h-4 min-w-[1rem] items-center justify-center rounded bg-accent px-1 font-mono text-[10px] font-semibold text-accent-fg tabular-nums">
                {advancedCount}
              </span>
            ) : null}
          </button>
          {showReset ? <ResetFiltersButton /> : null}
        </div>
      </div>
    </Form>

      {drawerOpen ? (
        <AdvancedFiltersDrawer
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          onApply={applyDrawer}
          onOpenTagsModal={openModal}
          filters={filters}
          sort={sort}
          useInterests={useInterests}
          initialTotal={initialTotal}
          facets={facets}
        />
      ) : null}
      {modalOpen ? (
        <SuperDetailedTagsModal
          open={modalOpen}
          onClose={() => {
            setModalOpen(false);
          }}
          onApply={applyModal}
          facets={facets}
          currentFilters={filters}
          sort={sort}
          useInterests={useInterests}
          initialTags={filters.tags}
          initialExcludeTags={filters.excludeTags ?? []}
          initialTagMode={filters.tagMode ?? "all"}
          initialTotal={initialTotal}
        />
      ) : null}
  </>
  );
}
export function ResetFiltersButton({ className = "" }: { className?: string }) {
  return (
    <Link
      to="/"
      className={`inline-flex h-7 items-center rounded-md border border-hairline bg-surface-1 px-2.5 font-mono text-[11px] text-heading hover:bg-surface-hover ${className}`}
    >
      Reset filters
    </Link>
  );
}

function ParsedQuerySummary({
  parsedQuery,
}: {
  parsedQuery: ParsedNaturalLanguageQuery;
}) {
  const parts: string[] = [];
  if (parsedQuery.extractedSkills.length > 0) {
    parts.push(`Skills: ${parsedQuery.extractedSkills.join(", ")}`);
  }
  if (parsedQuery.extractedLocations.length > 0) {
    parts.push(`Locations: ${parsedQuery.extractedLocations.join(", ")}`);
  }
  const filters = parsedQuery.filters;
  if (filters.mode) {
    parts.push(`Mode: ${filters.mode}`);
  }
  if (filters.role) {
    parts.push(`Role: ${filters.role}`);
  }
  if (filters.exp) {
    parts.push(`Exp: ${filters.exp}`);
  }
  if (filters.region) {
    parts.push(`Region: ${filters.region}`);
  }
  if (filters.days) {
    parts.push(`Days: ${filters.days}`);
  }
  if (parts.length === 0) {
    return null;
  }
  return (
    <div className="flex w-full flex-wrap items-center gap-1 rounded-md border border-hairline bg-surface-1 px-2 py-1.5 font-mono text-[11px] text-muted">
      <span>NL parsed: {parsedQuery.explanation}</span>
      {parts.map((part) => (
        <span
          key={part}
          className="rounded border border-hairline bg-surface-2 px-1.5 py-0.5 text-body"
        >
          {part}
        </span>
      ))}
    </div>
  );
}
