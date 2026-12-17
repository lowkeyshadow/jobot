import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from "react";
import type { JobFacets } from "../db/queries";
import {
  TAG_CATEGORIES,
  TAG_SET,
  type TagCategory,
  formatTagLabel,
} from "../lib/tagTaxonomy";
import { radarFiltersToSearchParams, type RadarFilters } from "../lib/radars";
import type { SortOrder } from "../lib/validation";

interface SuperDetailedTagsModalProps {
  open: boolean;
  onClose: () => void;
  onApply: (filters: Pick<RadarFilters, "tags" | "excludeTags" | "tagMode">) => void;
  facets: JobFacets | null;
  currentFilters: RadarFilters;
  sort: SortOrder;
  useInterests: boolean;
  initialTags: string[];
  initialExcludeTags: string[];
  initialTagMode: "all" | "any";
  initialMode: "include" | "exclude";
  initialTotal: number;
}

const TAG_ICONS: Record<string, JSX.Element> = {
  code: (
    <svg className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" />
    </svg>
  ),
  layout: (
    <svg className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2H5a2 2 0 00-2-2zM3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2H5a2 2 0 00-2-2z" />
    </svg>
  ),
  server: (
    <svg className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2-2v12a2 2 0 002 2z" />
    </svg>
  ),
  brain: (
    <svg className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M11.049 2.927c.3-.921 1.603-.921 1.902 0l1.519 4.674a1 1 0 001.519.892l4.674.302a1 1 0 01.892 1.519l.302 4.674a1 1 0 01-1.519.892l-4.674-.302a1 1 0 00-.892-1.519l-.302-4.674a1 1 0 01-.158-1.028c.3-.921 1.603-.921 1.902 0l1.519 4.674a1 1 0 001.519.892l4.674.302c.318.021.618.244.892.552l.302 4.674a1 1 0 01-1.519.892l-4.674-.302a1 1 0 00-1.519.892l-.302 4.674a1 1 0 01-.158 1.028c-.3.921-1.603.921-1.902 0l-1.519-4.674a1 1 0 00-1.519-.892l-4.674-.302a1 1 0 01-.892-1.519l-.302-4.674a1 1 0 00.158 1.028z" />
    </svg>
  ),
  cloud: (
    <svg className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M3.055 11H5a2 2 0 012 2v1a2 2 0 002 2 2 2 0 012-2v-1a2 2 0 012-2h2a2 2 0 012 2v1a2 2 0 002 2 2 2 0 012-2v-1a2 2 0 012-2h2a2 2 0 012 2v1a2 2 0 002 2 2 2 0 012-2v-1a2 2 0 012-2h2a2 2 0 012 2" />
    </svg>
  ),
  database: (
    <svg className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M9 17v-2m3 2v-4m3 4v-2m2-4v.01M21 12a9 9 0 01-9 9m9-9a9 9 0 00-9-9m9 9H3m9 9a9 9 0 019-9" />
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
      <path strokeLinecap="round" strokeLinejoin="round" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
    </svg>
  ),
  briefcase: (
    <svg className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M16 8v6m0 0l-4-4m4 4l4-4m-4 4V3m0 0l-4 4m4-4H4l4 4m4-4h8l4-4m0 0l-4-4m4 4V8m0 0l-4 4m4-4h-4" />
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

const pillIdle =
  "inline-flex h-6 items-center justify-between rounded border border-hairline bg-surface-2 px-2 py-0.5 text-[11px] font-mono text-body transition-colors hover:bg-surface-hover";
const pillActive =
  "inline-flex h-6 items-center justify-between rounded border border-accent bg-accent-soft px-2 py-0.5 text-[11px] font-mono text-accent";
const pillExclude =
  "inline-flex h-6 items-center justify-between rounded border border-danger bg-surface-2 px-2 py-0.5 text-[11px] font-mono text-danger";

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
  initialMode,
  initialTotal,
}: SuperDetailedTagsModalProps) {
  const searchRef = useRef<HTMLInputElement>(null);
  const [include, setInclude] = useState<string[]>(initialTags);
  const [exclude, setExclude] = useState<string[]>(initialExcludeTags);
  const [mode, setMode] = useState<"include" | "exclude">(initialMode);
  const [tagMode, setTagMode] = useState<"all" | "any">(initialTagMode);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("all");
  const [hideEmpty, setHideEmpty] = useState(false);
  const [liveCount, setLiveCount] = useState<number | null>(null);
  const [isCounting, setIsCounting] = useState(false);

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

  const filteredTags = useMemo(() => {
    const lower = search.trim().toLowerCase();
    const base = lower
      ? catalog
      : category === "all"
        ? catalog
        : category === "other"
          ? extraTags
          : (CATEGORY_BY_ID[category]?.tags ?? []);
    const matched = base.filter((tag) => {
      if (!lower) {
        return true;
      }
      const label = formatTagLabel(tag).toLowerCase();
      return tag.includes(lower) || label.includes(lower);
    });
    const counts = facets?.tagCounts;
    if (!counts) {
      return matched;
    }
    return [...matched].sort(
      (a, b) => (counts[b] ?? 0) - (counts[a] ?? 0),
    );
  }, [search, category, catalog, extraTags, facets]);

  const visibleTags = useMemo(
    () => filteredTags.filter((tag) => !hideEmpty || ((facets?.tagCounts[tag] ?? 0) > 0)),
    [filteredTags, hideEmpty, facets],
  );

  useEffect(() => {
    if (!open) {
      return;
    }
    searchRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const nextFilters: RadarFilters = {
        ...currentFilters,
        tags: include,
        excludeTags: exclude.length > 0 ? exclude : undefined,
        tagMode,
      };
      const params = radarFiltersToSearchParams(nextFilters);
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
  }, [open, currentFilters, sort, useInterests, include, exclude, tagMode]);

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
    onApply({
      tags: include,
      excludeTags: exclude.length > 0 ? exclude : undefined,
      tagMode,
    });
  }, [include, exclude, tagMode, onApply]);

  const clearTags = useCallback(() => {
    setInclude([]);
    setExclude([]);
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
        className="fixed inset-0 bg-surface/75 backdrop-blur-sm"
        onClick={onClose}
      />
      <div
        className="relative z-10 flex h-[min(86vh,700px)] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-hairline-strong bg-surface-1 shadow-2xl"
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
          </div>
          <div className="flex items-center gap-1.5">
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
              placeholder="Find a tag across all categories (e.g. rust, rag, fintech, visa-sponsorship)…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="h-8 w-full rounded-md border border-hairline bg-surface-1 px-3 text-xs text-heading outline-none placeholder:text-muted focus:border-accent"
            />
          </div>
        </div>

        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          <aside className="flex max-h-40 shrink-0 flex-row overflow-x-auto border-b border-hairline bg-surface-2 sm:max-h-none sm:w-56 sm:flex-col sm:overflow-y-auto sm:border-b-0 sm:border-r">
            <button
              type="button"
              onClick={() => setCategory("all")}
              className={`flex shrink-0 items-center justify-between gap-2 border-r border-hairline px-3 py-2 text-left font-mono text-[11px] transition-colors sm:w-full sm:border-b sm:border-r-0 ${
                category === "all" && !search.trim()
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
                    setCategory(cat.id);
                    setSearch("");
                  }}
                  className={`flex shrink-0 items-center justify-between gap-2 border-r border-hairline px-3 py-2 text-left font-mono text-[11px] transition-colors sm:w-full sm:border-b sm:border-r-0 ${
                    category === cat.id && !search.trim()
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
                  setCategory("other");
                  setSearch("");
                }}
                className={`flex shrink-0 items-center justify-between gap-2 border-r border-hairline px-3 py-2 text-left font-mono text-[11px] transition-colors sm:w-full sm:border-b sm:border-r-0 ${
                  category === "other" && !search.trim()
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
                          : tagJobCount === 0
                            ? `${pillIdle} opacity-60 hover:opacity-100`
                            : pillIdle
                    }`}
                  >
                    <span className="truncate">
                      {included ? "+ " : excluded ? "- " : ""}
                      {formatTagLabel(tag)}
                    </span>
                    <span className="tabular-nums text-[10px] text-muted">
                      {tagJobCount.toLocaleString("en-US")}
                    </span>
                  </button>
                );
              })}
              {visibleTags.length === 0 ? (
                <p className="text-xs text-muted">No tags match your search.</p>
              ) : null}
            </div>
          </section>
        </div>

        <div className="border-t border-hairline bg-surface px-4 py-2.5">
          {include.length > 0 || exclude.length > 0 ? (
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
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2.5">
              <select
                aria-label="Tag match mode"
                value={tagMode}
                onChange={(event) => setTagMode(event.target.value as "all" | "any")}
                className="h-7 rounded-md border border-hairline bg-surface-1 px-2 font-mono text-[11px] text-heading outline-none focus:border-accent"
              >
                <option value="all">Match ALL (AND)</option>
                <option value="any">Match ANY (OR)</option>
              </select>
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
              {include.length > 0 || exclude.length > 0 ? (
                <button
                  type="button"
                  onClick={clearTags}
                  className="h-7 rounded-md border border-hairline bg-surface-1 px-2.5 font-mono text-[11px] text-heading hover:bg-surface-hover"
                >
                  Clear tags
                </button>
              ) : null}
            </div>
            <button
              type="button"
              onClick={applyFilters}
              className="h-7 rounded-md border border-accent bg-accent px-3 font-mono text-[11px] font-medium text-accent-fg transition-opacity hover:opacity-90"
            >
              {isCounting ? "Counting…" : `✓ Show ${count.toLocaleString("en-US")} jobs`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
