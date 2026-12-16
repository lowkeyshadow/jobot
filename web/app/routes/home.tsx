import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { FilterBar, ResetFiltersButton } from "../components/FilterBar";
import { HeaderBar } from "../components/HeaderBar";
import { JobDetailInspector } from "../components/JobDetailInspector";
import { JobList } from "../components/JobList";
import { getDb, getRadarTelemetry, queryJobs } from "../db/queries";
import type { JobRow } from "../db/schema";
import {
  STARTER_RADARS,
  addRadar,
  applyThemeClass,
  clearHiddenIds,
  cloneRadar,
  countActiveFilters,
  getBrowserStorage,
  getRadars,
  loadHiddenIds,
  loadSavedIds,
  radarFiltersToSearchParams,
  removeRadar,
  resolveTheme,
  sameFilters,
  saveTheme,
  suggestRadarName,
  toggleHiddenId,
  toggleSavedId,
  type Radar,
  type RadarFilters,
  type RadarView,
  type ThemeMode,
} from "../lib/radars";
import { parseJobsQuery, type FreshnessDays, type SortOrder } from "../lib/validation";
import type { Route } from "./+types/home";

interface Filters {
  q: string;
  mode: string;
  role: string;
  region: string;
  exp: string;
  tags: string;
  days: FreshnessDays | null;
  salaryOnly: boolean;
  sort: SortOrder;
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const input = parseJobsQuery(new URL(request.url).searchParams);
  const db = getDb(context.cloudflare.env.DB);
  const [result, telemetry] = await Promise.all([
    queryJobs(db, input),
    getRadarTelemetry(db),
  ]);

  const filters: Filters = {
    q: input.q ?? "",
    mode: input.mode ?? "",
    role: input.role ?? "",
    region: input.region ?? "",
    exp: input.exp ?? "",
    tags: input.tags.join(","),
    days: input.days ?? null,
    salaryOnly: input.salaryOnly,
    sort: input.sort,
  };

  return { ...result, filters, telemetry };
}

export default function Home({ loaderData }: Route.ComponentProps) {
  const {
    jobs,
    page,
    total,
    totalPages,
    hasNext,
    hasPrev,
    filters,
    telemetry,
  } = loaderData;

  const navigate = useNavigate();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [radars, setRadars] = useState<Radar[]>(() =>
    STARTER_RADARS.map(cloneRadar),
  );
  const [savedIds, setSavedIds] = useState<Set<string>>(() => new Set());
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(() => new Set());
  const [theme, setTheme] = useState<ThemeMode>("dark");
  const [view, setView] = useState<RadarView>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);

  useEffect(() => {
    const storage = getBrowserStorage();
    const storedTheme = resolveTheme(storage);
    setTheme(storedTheme);
    applyThemeClass(storedTheme);
    setRadars(getRadars(storage));
    setSavedIds(loadSavedIds(storage));
    setHiddenIds(loadHiddenIds(storage));
  }, []);

  const currentFilters = useMemo<RadarFilters>(
    () => ({
      q: filters.q,
      mode: (filters.mode || "") as RadarFilters["mode"],
      role: (filters.role || "") as RadarFilters["role"],
      region: (filters.region || "") as RadarFilters["region"],
      exp: (filters.exp || "") as RadarFilters["exp"],
      tags: filters.tags ? filters.tags.split(",").filter(Boolean) : [],
      days: filters.days,
      salaryOnly: filters.salaryOnly,
    }),
    [
      filters.q,
      filters.mode,
      filters.role,
      filters.region,
      filters.exp,
      filters.tags,
      filters.days,
      filters.salaryOnly,
    ],
  );

  const activeFilterCount = countActiveFilters(currentFilters);
  const activeRadar = useMemo(
    () =>
      radars.find((radar) => sameFilters(radar.filters, currentFilters)) ??
      null,
    [radars, currentFilters],
  );
  const canSaveRadar = activeFilterCount > 0 && activeRadar === null;

  const visibleJobs = useMemo(() => {
    if (view === "saved") {
      return jobs.filter((job) => savedIds.has(job.id));
    }
    if (view === "hidden") {
      return jobs.filter((job) => hiddenIds.has(job.id));
    }
    return jobs.filter((job) => !hiddenIds.has(job.id));
  }, [jobs, view, savedIds, hiddenIds]);

  const selectedJob = useMemo(
    () => visibleJobs.find((job) => job.id === selectedId) ?? null,
    [visibleJobs, selectedId],
  );

  const showFilterReset =
    activeFilterCount > 0 && !(view === "all" && visibleJobs.length === 0);

  const selectJob = useCallback((id: string) => {
    setSelectedId(id);
    setInspectorOpen(true);
  }, []);

  const inspectJob = useCallback((id: string) => {
    setSelectedId(id);
    setInspectorOpen(true);
  }, []);

  const toggleSave = useCallback((id: string) => {
    setSavedIds(toggleSavedId(id, getBrowserStorage()));
  }, []);

  const hideJob = useCallback(
    (id: string) => {
      const index = visibleJobs.findIndex((job) => job.id === id);
      const nextJob =
        index >= 0
          ? (visibleJobs[index + 1] ?? visibleJobs[index - 1] ?? null)
          : null;
      setHiddenIds(toggleHiddenId(id, getBrowserStorage()));
      if (id === selectedId) {
        setSelectedId(nextJob?.id ?? null);
        if (!nextJob) {
          setInspectorOpen(false);
        }
      }
    },
    [visibleJobs, selectedId],
  );

  const applyJob = useCallback((job: JobRow) => {
    if (typeof window !== "undefined") {
      window.open(job.applyUrl, "_blank", "noopener,noreferrer");
    }
  }, []);

  const moveSelection = useCallback(
    (delta: number) => {
      if (visibleJobs.length === 0) {
        return;
      }
      const currentIndex = visibleJobs.findIndex(
        (job) => job.id === selectedId,
      );
      const nextIndex =
        currentIndex === -1
          ? delta > 0
            ? 0
            : visibleJobs.length - 1
          : Math.min(
              visibleJobs.length - 1,
              Math.max(0, currentIndex + delta),
            );
      const next = visibleJobs[nextIndex];
      if (next) {
        setSelectedId(next.id);
      }
    },
    [visibleJobs, selectedId],
  );

  const selectRadar = useCallback(
    (id: string) => {
      const radar = radars.find((entry) => entry.id === id);
      if (!radar) {
        return;
      }
      const query = radarFiltersToSearchParams(radar.filters).toString();
      navigate(query ? `/?${query}` : "/");
      setView("all");
      setSelectedId(null);
    },
    [navigate, radars],
  );

  const saveRadar = useCallback(() => {
    const storage = getBrowserStorage();
    addRadar(currentFilters, suggestRadarName(currentFilters), storage);
    setRadars(getRadars(storage));
    setView("all");
  }, [currentFilters]);

  const deleteRadar = useCallback((id: string) => {
    setRadars(removeRadar(id, getBrowserStorage()));
  }, []);

  const clearHidden = useCallback(() => {
    setHiddenIds(clearHiddenIds(getBrowserStorage()));
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme((previous) => {
      const next: ThemeMode = previous === "dark" ? "light" : "dark";
      saveTheme(next, getBrowserStorage());
      applyThemeClass(next);
      return next;
    });
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isTyping = Boolean(
        target &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.tagName === "SELECT" ||
            target.isContentEditable),
      );
      const key = event.key;

      if ((event.metaKey || event.ctrlKey) && key.toLowerCase() === "k") {
        event.preventDefault();
        searchInputRef.current?.focus();
        return;
      }

      if (key === "/" && !isTyping) {
        event.preventDefault();
        searchInputRef.current?.focus();
        return;
      }

      if (key === "Escape") {
        if (inspectorOpen) {
          event.preventDefault();
          setInspectorOpen(false);
        } else if (selectedId) {
          setSelectedId(null);
        }
        return;
      }

      if (isTyping) {
        return;
      }

      if (key === "j") {
        event.preventDefault();
        moveSelection(1);
      } else if (key === "k") {
        event.preventDefault();
        moveSelection(-1);
      } else if (key === "Enter") {
        if (selectedJob) {
          event.preventDefault();
          setInspectorOpen(true);
        }
      } else if (key === "s") {
        if (selectedJob) {
          event.preventDefault();
          toggleSave(selectedJob.id);
        }
      } else if (key === "h") {
        if (selectedJob) {
          event.preventDefault();
          hideJob(selectedJob.id);
        }
      } else if (key === "o") {
        if (selectedJob) {
          event.preventDefault();
          applyJob(selectedJob);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    applyJob,
    hideJob,
    inspectorOpen,
    moveSelection,
    selectedId,
    selectedJob,
    toggleSave,
  ]);

  return (
    <div className="min-h-screen bg-surface">
      <HeaderBar
        telemetry={telemetry}
        radars={radars}
        activeRadarId={activeRadar?.id ?? null}
        canSaveRadar={canSaveRadar}
        view={view}
        savedCount={savedIds.size}
        hiddenCount={hiddenIds.size}
        theme={theme}
        onSelectRadar={selectRadar}
        onSaveRadar={saveRadar}
        onDeleteRadar={deleteRadar}
        onViewChange={setView}
        onClearHidden={clearHidden}
        onToggleTheme={toggleTheme}
      />

      <FilterBar
        filters={currentFilters}
        showReset={showFilterReset}
        searchInputRef={searchInputRef}
        sort={filters.sort}
      />

      <main className="mx-auto grid w-full max-w-[1600px] grid-cols-1 gap-3 px-3 pb-10 pt-3 sm:px-5 lg:grid-cols-[minmax(0,1fr)_minmax(22rem,28rem)] lg:items-start">
        <section className="min-w-0">
          {visibleJobs.length > 0 ? (
            <JobList
              jobs={visibleJobs}
              selectedId={selectedId}
              savedIds={savedIds}
              hiddenIds={hiddenIds}
              view={view}
              onSelect={selectJob}
              onInspect={inspectJob}
              onToggleSave={toggleSave}
              onToggleHide={hideJob}
            />
          ) : (
            <EmptyState
              view={view}
              total={total}
              activeFilterCount={activeFilterCount}
              onBrowseAll={() => setView("all")}
            />
          )}

          {view === "all" && totalPages > 1 ? (
            <Pagination
              page={page}
              totalPages={totalPages}
              hasPrev={hasPrev}
              hasNext={hasNext}
              filters={filters}
            />
          ) : null}
        </section>

        <JobDetailInspector
          job={selectedJob}
          open={inspectorOpen}
          saved={selectedJob ? savedIds.has(selectedJob.id) : false}
          hidden={selectedJob ? hiddenIds.has(selectedJob.id) : false}
          onClose={() => setInspectorOpen(false)}
          onToggleSave={toggleSave}
          onToggleHide={hideJob}
        />
      </main>
    </div>
  );
}

interface EmptyStateProps {
  view: RadarView;
  total: number;
  activeFilterCount: number;
  onBrowseAll: () => void;
}

function EmptyState({
  view,
  total,
  activeFilterCount,
  onBrowseAll,
}: EmptyStateProps) {
  if (view === "saved") {
    return (
      <section className="flex flex-col items-start gap-3 rounded-lg border border-hairline bg-surface-1 p-6">
        <h2 className="text-lg font-semibold text-heading">
          No saved jobs yet.
        </h2>
        <p className="text-sm text-body">
          Select a job and press <kbd className="font-mono text-heading">s</kbd>{" "}
          to bookmark it here.
        </p>
        <button
          type="button"
          onClick={onBrowseAll}
          className="rounded-md border border-hairline bg-surface-2 px-3 py-2 text-sm text-heading hover:bg-surface-hover"
        >
          Browse all jobs
        </button>
      </section>
    );
  }

  if (view === "hidden") {
    return (
      <section className="flex flex-col items-start gap-3 rounded-lg border border-hairline bg-surface-1 p-6">
        <h2 className="text-lg font-semibold text-heading">
          Nothing hidden.
        </h2>
        <p className="text-sm text-body">
          Press <kbd className="font-mono text-heading">h</kbd> on a job to
          dismiss it from the main feed.
        </p>
      </section>
    );
  }

  return (
    <section className="flex flex-col items-start gap-3 rounded-lg border border-hairline bg-surface-1 p-6">
      <h2 className="text-lg font-semibold text-heading">
        No jobs match these filters.
      </h2>
      <p className="text-sm text-body">
        {activeFilterCount > 0
          ? "Loosen the filters to see the rest of the radar."
          : total > 0
            ? "Every active job is currently hidden."
            : "The scraper runs nightly. New roles will appear here."}
      </p>
      {activeFilterCount > 0 ? <ResetFiltersButton /> : null}
    </section>
  );
}

interface PaginationProps {
  page: number;
  totalPages: number;
  hasPrev: boolean;
  hasNext: boolean;
  filters: Filters;
}

function Pagination({
  page,
  totalPages,
  hasPrev,
  hasNext,
  filters,
}: PaginationProps) {
  return (
    <nav
      aria-label="Pagination"
      className="mt-3 flex items-center justify-between border-t border-hairline pt-3 font-mono text-xs text-muted"
    >
      {hasPrev ? (
        <Link
          to={pageHref(page - 1, filters)}
          className="rounded-md border border-hairline bg-surface-1 px-3 py-1.5 text-heading hover:bg-surface-hover"
        >
          ← Newer
        </Link>
      ) : (
        <span />
      )}
      <span className="tabular-nums">
        {page} / {totalPages}
      </span>
      {hasNext ? (
        <Link
          to={pageHref(page + 1, filters)}
          className="rounded-md border border-hairline bg-surface-1 px-3 py-1.5 text-heading hover:bg-surface-hover"
        >
          Older →
        </Link>
      ) : (
        <span />
      )}
    </nav>
  );
}

function pageHref(targetPage: number, filters: Filters): string {
  const params = new URLSearchParams();
  if (filters.q) params.set("q", filters.q);
  if (filters.mode) params.set("mode", filters.mode);
  if (filters.role) params.set("role", filters.role);
  if (filters.region) params.set("region", filters.region);
  if (filters.exp) params.set("exp", filters.exp);
  if (filters.tags) params.set("tags", filters.tags);
  if (filters.days) params.set("days", String(filters.days));
  if (filters.salaryOnly) params.set("salary", "1");
  if (filters.sort === "newest") params.set("sort", "newest");
  if (targetPage > 1) params.set("page", String(targetPage));
  const query = params.toString();
  return query ? `/?${query}` : "/";
}
