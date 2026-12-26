import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { inArray } from "drizzle-orm";
import {
  Link,
  useLocation,
  useNavigate,
  useNavigation,
  useRevalidator,
} from "react-router";
import { FilterBar, ResetFiltersButton } from "../components/FilterBar";
import { applyNaturalLanguageQuery, type ParsedNaturalLanguageQuery } from "../lib/nlQuery";
import {
  listUserFeedback,
  loadFeedbackAdjustments,
  type JobFeedbackSignal,
} from "../lib/feedback";
import { getDefaultCandidateProfile } from "../lib/profiles";
import {
  listApplications,
  type JobApplicationRecord,
  type PipelineStage,
} from "../lib/pipeline";
import {
  scoreJobForCandidate,
  type CandidateProfile,
  type JobMatchScore,
} from "../lib/matching";
import { HeaderBar, type HeaderUser } from "../components/HeaderBar";
import { JobDetailInspector } from "../components/JobDetailInspector";
import { JobList } from "../components/JobList";
import { getDb, getRadarTelemetry, queryJobs, type JobFacets } from "../db/queries";
import { jobs as jobsTable, type JobRow } from "../db/schema";
import {
  buildInterestSummary,
  hasConfiguredInterests,
  loadUserInterests,
  type UserInterests,
} from "../lib/interests";
import {
  STARTER_RADARS,
  STORAGE_KEYS,
  addRadar,
  applyThemeClass,
  clearHiddenIds,
  cloneRadar,
  countActiveFilters,
  getBrowserStorage,
  getRadars,
  loadCustomRadars,
  loadHiddenIds,
  loadSavedIds,
  loadTheme,
  radarFiltersToSearchParams,
  removeRadar,
  resolveTheme,
  sameFilters,
  saveIdSet,
  saveTheme,
  searchParamsToRadarFilters,
  suggestRadarName,
  type Radar,
  type RadarFilters,
  type RadarView,
  type ThemeMode,
} from "../lib/radars";
import {
  getSessionFromRequest,
  loadUserSyncState,
  type UserSyncState,
} from "../lib/session";
import {
  consumeRouteRevalidating,
  getCachedRouteData,
  getRouteCacheVersion,
  invalidateRouteCache,
  markRouteRevalidating,
  setCachedRouteData,
} from "../lib/routeCache";
import {
  parseJobsQuery,
  type ExperienceFilter,
  type FreshnessDays,
  type Region,
  type RoleCategory,
  type Source,
  type SortOrder,
  type WorkMode,
} from "../lib/validation";
import { safeHttpUrl } from "../lib/format";
import type { Route } from "./+types/home";

export function meta() {
  return [
    { title: "Jobot — Remote Job Radar" },
    {
      name: "description",
      content:
        "Remote software engineering jobs aggregated nightly from ATS boards, startup directories, and remote job boards.",
    },
  ];
}

interface ToastState {
  message: string;
  tone: "info" | "error";
  undoLabel?: string;
  onUndo?: () => void;
}

interface AccountSyncResponse {
  radars?: Radar[];
  savedIds?: string[];
  hiddenIds?: string[];
  theme?: ThemeMode;
}

async function postAccountSync(
  payload: Record<string, unknown>,
): Promise<AccountSyncResponse | null> {
  invalidateRouteCache();
  try {
    const response = await fetch("/api/account/sync", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      return null;
    }
    return (await response.json()) as AccountSyncResponse;
  } catch {
    return null;
  }
}

function authErrorMessage(code: string): string {
  switch (code) {
    case "oauth_not_configured":
      return "Google sign-in is not configured for this deployment yet.";
    case "access_denied":
      return "Sign-in was cancelled before it completed.";
    case "invalid_state":
      return "The sign-in request expired. Please try again.";
    case "missing_code":
    case "token_exchange_failed":
    case "invalid_id_token":
    case "unverified_email":
    case "userinfo_failed":
    case "oauth_failed":
      return "We could not complete Google sign-in. Please try again.";
    default:
      return "Sign-in failed. Please try again.";
  }
}

function toPublicUser(user: {
  id: string;
  name: string;
  email: string;
  avatarUrl: string;
}): HeaderUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    avatarUrl: user.avatarUrl,
  };
}

interface Filters {
  q: string;
  mode: string;
  modes?: WorkMode[];
  role: string;
  roles?: RoleCategory[];
  region: string;
  regions?: Region[];
  exp: string;
  exps?: ExperienceFilter[];
  sources?: Source[];
  tags: string;
  days: FreshnessDays | null;
  salaryOnly: boolean;
  interests: boolean;
  sort: SortOrder;
  excludeTags?: string[];
  tagMode?: "all" | "any";
  minSalary?: number;
  queries?: string[];
  locations?: string[];
  nl: boolean;
  minMatchScore?: number;
  eligibleCountry?: string;
  geoMode?: "confirmed" | "include_uncertain";
  excludeTerms?: string[];
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const url = new URL(request.url);
  let input = parseJobsQuery(url.searchParams);
  const env = context.cloudflare.env;
  const db = getDb(env.DB);
  const session = await getSessionFromRequest(
    request,
    env,
    context.cloudflare.ctx,
  );

  let parsedQuery: ParsedNaturalLanguageQuery | null = null;
  if (input.nl === true) {
    const applied = applyNaturalLanguageQuery(input, input.q ?? "");
    input = applied.input;
    parsedQuery = applied.parsedQuery;
  }
  const minMatchScoreRaw =
    url.searchParams.get("min_match_score") ??
    url.searchParams.get("minMatchScore");
  let minMatchScore: number | undefined;
  if (minMatchScoreRaw) {
    const parsedMinMatchScore = Number.parseInt(minMatchScoreRaw, 10);
    if (
      Number.isFinite(parsedMinMatchScore) &&
      parsedMinMatchScore >= 0 &&
      parsedMinMatchScore <= 100
    ) {
      minMatchScore = parsedMinMatchScore;
    }
  }

  const viewParam = url.searchParams.get("view");
  const initialView: RadarView =
    viewParam === "saved" || viewParam === "hidden" ? viewParam : "all";
  let result: Awaited<ReturnType<typeof queryJobs>>;
  let telemetry: Awaited<ReturnType<typeof getRadarTelemetry>>;
  let accountState: UserSyncState | null;
  let loadedInterests: UserInterests | null;

  if (input.interests && session) {
    loadedInterests = await loadUserInterests(env, session.user.id);
    const configured = hasConfiguredInterests(loadedInterests);
    [result, telemetry, accountState] = await Promise.all([
      queryJobs(db, input, {
        interests: configured ? loadedInterests : null,
      }),
      getRadarTelemetry(db, { includeSources: false }),
      loadUserSyncState(env, session.user.id),
    ]);
  } else {
    [result, telemetry, accountState, loadedInterests] = await Promise.all([
      queryJobs(db, input),
      getRadarTelemetry(db, { includeSources: false }),
      session ? loadUserSyncState(env, session.user.id) : Promise.resolve(null),
      session ? loadUserInterests(env, session.user.id) : Promise.resolve(null),
    ]);
  }

  let viewJobs: JobRow[] | null = null;
  if (session && accountState && (initialView === "saved" || initialView === "hidden")) {
    const targetIds =
      initialView === "saved" ? accountState.savedIds : accountState.hiddenIds;
    if (targetIds.length > 0) {
      const chunks: string[][] = [];
      for (let i = 0; i < targetIds.length; i += 80) {
        chunks.push(targetIds.slice(i, i + 80));
      }
      const loaded: JobRow[] = [];
      for (const chunkIds of chunks) {
        const chunkRows = await db
          .select()
          .from(jobsTable)
          .where(inArray(jobsTable.id, chunkIds));
        loaded.push(...chunkRows);
      }
      const byId = new Map(loaded.map((row) => [row.id, row]));
      viewJobs = targetIds
        .map((id) => byId.get(id))
        .filter((row): row is JobRow => Boolean(row));
    } else {
      viewJobs = [];
    }
  }

  let matchScores: Record<string, JobMatchScore> | null = null;
  let pipelineStages: Record<string, PipelineStage> | null = null;
  let applications: JobApplicationRecord[] | null = null;
  let activeProfile: CandidateProfile | null = null;
  const feedbackByJob: Record<string, JobFeedbackSignal> = {};

  if (session) {
    const [profile, adjustments, apps, feedbackRecords] = await Promise.all([
      getDefaultCandidateProfile(env, session.user.id),
      loadFeedbackAdjustments(env, session.user.id),
      listApplications(env, session.user.id),
      listUserFeedback(env, session.user.id),
    ]);
    activeProfile = profile;
    applications = apps;
    matchScores = {};
    for (const job of result.jobs) {
      matchScores[job.id] = scoreJobForCandidate(job, profile, {
        feedbackAdjustments: adjustments,
      });
    }
    pipelineStages = {};
    for (const application of apps) {
      pipelineStages[application.jobId] = application.stage;
    }
    for (const record of feedbackRecords) {
      feedbackByJob[record.jobId] = record.signal;
    }
  }

  if (minMatchScore != null && matchScores) {
    result.jobs = result.jobs.filter(
      (job) => (matchScores![job.id]?.overallMatch ?? 0) >= minMatchScore,
    );
  }

  if (input.sort === "best_match" && matchScores) {
    const ordered = result.jobs
      .map((job, index) => ({ job, index }))
      .sort((a, b) => {
        const left = matchScores![a.job.id]?.rankingScore ?? 0;
        const right = matchScores![b.job.id]?.rankingScore ?? 0;
        if (right !== left) {
          return right - left;
        }
        return a.index - b.index;
      });
    result.jobs = ordered.map((entry) => entry.job);
  }

  const hasInterests = Boolean(
    loadedInterests && hasConfiguredInterests(loadedInterests),
  );
  const userInterests = hasInterests ? loadedInterests : null;
  const interestSummary =
    userInterests ? buildInterestSummary(userInterests) : null;

  const filters: Filters = {
    q: input.q ?? "",
    mode: input.mode ?? "",
    modes: input.modes,
    role: input.role ?? "",
    roles: input.roles,
    region: input.region ?? "",
    regions: input.regions,
    exp: input.exp ?? "",
    exps: input.exps,
    sources: input.sources,
    tags: input.tags.join(","),
    days: input.days ?? null,
    salaryOnly: input.salaryOnly,
    interests: Boolean(input.interests && hasInterests),
    sort: input.sort,
    excludeTags: input.excludeTags,
    tagMode: input.tagMode,
    minSalary: input.minSalary,
    queries: input.queries ?? [],
    locations: input.locations ?? [],
    nl: parsedQuery !== null,
    minMatchScore,
    eligibleCountry: input.eligibleCountry,
    geoMode: input.geoMode,
    excludeTerms: input.excludeTerms,
  };

  return {
    ...result,
    filters,
    telemetry,
    user: session ? toPublicUser(session.user) : null,
    accountState,
    authError: url.searchParams.get("auth_error"),
    accountDeleted: url.searchParams.get("account_deleted") === "1",
    hasInterests,
    interestSummary,
    parsedQuery,
    matchScores,
    pipelineStages,
    applications,
    activeProfile,
    feedbackByJob,
    initialView,
    viewJobs,
  };
}

export async function clientLoader({
  request,
  serverLoader,
}: Route.ClientLoaderArgs) {
  const url = new URL(request.url);
  const key = url.pathname + url.search;

  if (!consumeRouteRevalidating(key)) {
    const cached = getCachedRouteData<Awaited<ReturnType<typeof serverLoader>>>(
      key,
    );
    if (cached) {
      return cached.data;
    }
  }

  const version = getRouteCacheVersion();
  const data = await serverLoader();
  setCachedRouteData(key, data, version);
  return data;
}

export default function Home({ loaderData }: Route.ComponentProps) {
  const {
    jobs,
    page,
    pageSize,
    total,
    totalPages,
    hasNext,
    hasPrev,
    filters,
    telemetry,
    user,
    accountState,
    authError,
    accountDeleted,
    hasInterests,
    interestSummary,
    parsedQuery,
    matchScores,
    applications,
    activeProfile,
    feedbackByJob: initialFeedbackByJob,
    initialView,
    viewJobs,
  } = loaderData;

  const navigate = useNavigate();
  const navigation = useNavigation();
  const location = useLocation();
  const revalidator = useRevalidator();
  const isNavigating = navigation.state !== "idle";
  const signedIn = Boolean(user);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const bootstrappedUserIdRef = useRef<string | null>(null);
  const lastCachedLoaderDataRef = useRef<typeof loaderData | null>(null);
  const revalidatedKeyRef = useRef<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const routeKey = location.pathname + location.search;
  const [radars, setRadars] = useState<Radar[]>(() =>
    accountState
      ? [
          ...STARTER_RADARS.map(cloneRadar),
          ...accountState.radars.map(cloneRadar),
        ]
      : STARTER_RADARS.map(cloneRadar),
  );
  const [savedIds, setSavedIds] = useState<Set<string>>(
    () => new Set(accountState?.savedIds ?? []),
  );
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(
    () => new Set(accountState?.hiddenIds ?? []),
  );
  const [theme, setTheme] = useState<ThemeMode>(
    () => accountState?.theme ?? "dark",
  );
  const [view, setView] = useState<RadarView>(initialView ?? "all");
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    const params = new URLSearchParams(location.search);
    return params.get("job");
  });
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(() => {
    const params = new URLSearchParams(location.search);
    return Boolean(params.get("job"));
  });
  const [noticeDismissed, setNoticeDismissed] = useState(false);
  const [facets, setFacets] = useState<JobFacets | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [applicationsByJobId, setApplicationsByJobId] = useState<
    Record<string, JobApplicationRecord | null>
  >(() => {
    const map: Record<string, JobApplicationRecord | null> = {};
    for (const application of applications ?? []) {
      map[application.jobId] = application;
    }
    return map;
  });
  const [feedbackByJob, setFeedbackByJob] = useState<
    Record<string, JobFeedbackSignal | null>
  >(() => ({ ...(initialFeedbackByJob ?? {}) }));
  const facetsReadyRef = useRef(false);

  useEffect(() => {
    const map: Record<string, JobApplicationRecord | null> = {};
    for (const application of applications ?? []) {
      map[application.jobId] = application;
    }
    setApplicationsByJobId(map);
  }, [applications]);

  useEffect(() => {
    setFeedbackByJob({ ...(initialFeedbackByJob ?? {}) });
  }, [initialFeedbackByJob]);

  const pipelineStages = useMemo(() => {
    const map: Record<string, PipelineStage> = {};
    for (const [jobId, application] of Object.entries(applicationsByJobId)) {
      if (application) {
        map[jobId] = application.stage;
      }
    }
    return map;
  }, [applicationsByJobId]);

  const handleApplicationChange = useCallback(
    (jobId: string, application: JobApplicationRecord | null) => {
      setApplicationsByJobId((previous) => ({
        ...previous,
        [jobId]: application,
      }));
    },
    [],
  );

  const handleFeedbackChange = useCallback(
    (jobId: string, signal: JobFeedbackSignal | null) => {
      setFeedbackByJob((previous) => ({
        ...previous,
        [jobId]: signal,
      }));
    },
    [],
  );

  const showToast = useCallback((next: ToastState, durationMs = 4000) => {
    setToast(next);
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
    }, durationMs);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const syncSelectedJobUrl = useCallback((jobId: string | null) => {
    if (typeof window === "undefined") {
      return;
    }
    const url = new URL(window.location.href);
    if (jobId) {
      url.searchParams.set("job", jobId);
    } else {
      url.searchParams.delete("job");
    }
    const nextUrl = `${url.pathname}${url.search}${url.hash}`;
    window.history.replaceState(window.history.state, "", nextUrl);
  }, []);

  const loadFacets = useCallback(async () => {
    if (facetsReadyRef.current) {
      return;
    }
    facetsReadyRef.current = true;
    try {
      const response = await fetch("/api/facets");
      if (response.ok) {
        setFacets((await response.json()) as JobFacets);
      } else {
        facetsReadyRef.current = false;
        console.error("facets_fetch_failed", { status: response.status });
      }
    } catch (error) {
      facetsReadyRef.current = false;
      console.error("facets_fetch_failed", {
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }, []);

  useEffect(() => {
    if (revalidatedKeyRef.current && revalidatedKeyRef.current !== routeKey) {
      revalidatedKeyRef.current = null;
    }
    const cached = getCachedRouteData<typeof loaderData>(routeKey);
    if (!cached) {
      // Avoid re-caching stale pre-mutation loaderData after invalidateRouteCache().
      if (lastCachedLoaderDataRef.current !== loaderData) {
        lastCachedLoaderDataRef.current = loaderData;
        setCachedRouteData(routeKey, loaderData, getRouteCacheVersion());
      }
      return;
    }
    lastCachedLoaderDataRef.current = loaderData;
    if (!cached.isStale) {
      revalidatedKeyRef.current = null;
      return;
    }
    if (revalidator.state === "idle" && revalidatedKeyRef.current !== routeKey) {
      revalidatedKeyRef.current = routeKey;
      markRouteRevalidating(routeKey);
      void revalidator.revalidate();
    }
  }, [routeKey, loaderData, revalidator]);

  const applyAccountState = useCallback((state: UserSyncState) => {
    const storage = getBrowserStorage();
    setTheme(state.theme);
    applyThemeClass(state.theme);
    saveTheme(state.theme, storage);
    setRadars([
      ...STARTER_RADARS.map(cloneRadar),
      ...state.radars.map(cloneRadar),
    ]);
    if (storage) {
      try {
        storage.setItem(STORAGE_KEYS.radars, JSON.stringify(state.radars));
      } catch {
        // Ignore quota or privacy-mode failures: radars remain server-backed.
      }
    }
    const nextSaved = new Set(state.savedIds);
    const nextHidden = new Set(state.hiddenIds);
    setSavedIds(nextSaved);
    setHiddenIds(nextHidden);
    saveIdSet(STORAGE_KEYS.savedIds, nextSaved, storage);
    saveIdSet(STORAGE_KEYS.hiddenIds, nextHidden, storage);
  }, []);

  useEffect(() => {
    const storage = getBrowserStorage();
    const syncMarkerKey = "jobot.synced_user.v1";

    if (!accountState || !user) {
      bootstrappedUserIdRef.current = null;
      if (storage) {
        try {
          storage.removeItem(syncMarkerKey);
        } catch {
          // Ignore storage failures in restricted contexts.
        }
      }
      const storedTheme = resolveTheme(storage);
      setTheme(storedTheme);
      applyThemeClass(storedTheme);
      setRadars(getRadars(storage));
      setSavedIds(loadSavedIds(storage));
      setHiddenIds(loadHiddenIds(storage));
      return;
    }

    applyAccountState(accountState);

    if (bootstrappedUserIdRef.current === user.id) {
      return;
    }
    bootstrappedUserIdRef.current = user.id;

    let alreadySyncedUser = false;
    if (storage) {
      try {
        alreadySyncedUser = storage.getItem(syncMarkerKey) === user.id;
      } catch {
        alreadySyncedUser = false;
      }
    }

    const localRadars = loadCustomRadars(storage);
    const localSaved = loadSavedIds(storage);
    const localHidden = loadHiddenIds(storage);
    const localTheme = loadTheme(storage);
    const hasLocalState =
      localRadars.length > 0 || localSaved.size > 0 || localHidden.size > 0;

    if (storage) {
      try {
        storage.setItem(syncMarkerKey, user.id);
      } catch {
        // Ignore storage failures in restricted contexts.
      }
    }

    if (alreadySyncedUser || !hasLocalState) {
      return;
    }

    void postAccountSync({
      action: "bootstrap",
      radars: localRadars,
      savedIds: Array.from(localSaved),
      hiddenIds: Array.from(localHidden),
      theme: localTheme ?? undefined,
    }).then((merged) => {
      if (
        merged &&
        Array.isArray(merged.radars) &&
        Array.isArray(merged.savedIds) &&
        Array.isArray(merged.hiddenIds) &&
        merged.theme
      ) {
        applyAccountState(merged as UserSyncState);
      }
    });
  }, [accountState, applyAccountState, user]);

  const currentFilters = useMemo<RadarFilters>(
    () => ({
      q: filters.q,
      mode: (filters.mode || "") as RadarFilters["mode"],
      modes: filters.modes,
      role: (filters.role || "") as RadarFilters["role"],
      roles: filters.roles,
      region: (filters.region || "") as RadarFilters["region"],
      regions: filters.regions,
      exp: (filters.exp || "") as RadarFilters["exp"],
      exps: filters.exps,
      sources: filters.sources,
      tags: filters.tags ? filters.tags.split(",").filter(Boolean) : [],
      excludeTags: filters.excludeTags,
      tagMode: filters.tagMode,
      minSalary: filters.minSalary,
      queries: filters.queries ?? [],
      locations: filters.locations ?? [],
      minMatchScore: filters.minMatchScore,
      days: filters.days,
      salaryOnly: filters.salaryOnly,
      eligibleCountry: filters.eligibleCountry,
      geoMode: filters.geoMode,
      excludeTerms: filters.excludeTerms,
    }),
    [
      filters.q,
      filters.mode,
      filters.modes,
      filters.role,
      filters.roles,
      filters.region,
      filters.regions,
      filters.exp,
      filters.exps,
      filters.sources,
      filters.tags,
      filters.excludeTags,
      filters.tagMode,
      filters.minSalary,
      filters.queries,
      filters.locations,
      filters.minMatchScore,
      filters.days,
      filters.salaryOnly,
      filters.eligibleCountry,
      filters.geoMode,
      filters.excludeTerms,
    ],
  );

  const activeFilterCount =
    countActiveFilters(currentFilters) + (filters.interests ? 1 : 0);
  const pendingFilters = useMemo(
    () =>
      navigation.location
        ? searchParamsToRadarFilters(
            new URLSearchParams(navigation.location.search),
          )
        : null,
    [navigation.location],
  );
  const activeRadar = useMemo(
    () =>
      radars.find((radar) =>
        sameFilters(radar.filters, pendingFilters ?? currentFilters),
      ) ?? null,
    [radars, pendingFilters, currentFilters],
  );
  const canSaveRadar = activeFilterCount > 0 && activeRadar === null;

  const visibleJobs = useMemo(() => {
    if (view === "saved") {
      const source = view === initialView && viewJobs ? viewJobs : jobs;
      return source.filter((job) => savedIds.has(job.id));
    }
    if (view === "hidden") {
      const source = view === initialView && viewJobs ? viewJobs : jobs;
      return source.filter((job) => hiddenIds.has(job.id));
    }
    return jobs.filter((job) => !hiddenIds.has(job.id));
  }, [jobs, view, initialView, viewJobs, savedIds, hiddenIds]);

  const selectedJob = useMemo(
    () => visibleJobs.find((job) => job.id === selectedId) ?? null,
    [visibleJobs, selectedId],
  );

  const hiddenOnPage =
    view === "all" ? jobs.length - visibleJobs.length : 0;
  const rangeStart = (page - 1) * pageSize + 1;
  const rangeEnd = rangeStart + Math.max(visibleJobs.length - 1, 0);

  const showFilterReset =
    activeFilterCount > 0 && !(view === "all" && visibleJobs.length === 0);

  const selectJob = useCallback(
    (id: string) => {
      setSelectedId(id);
      setInspectorOpen(true);
      syncSelectedJobUrl(id);
    },
    [syncSelectedJobUrl],
  );

  const inspectJob = useCallback(
    (id: string) => {
      setSelectedId(id);
      setInspectorOpen(true);
      syncSelectedJobUrl(id);
    },
    [syncSelectedJobUrl],
  );

  const toggleSave = useCallback(
    (id: string) => {
      const previous = new Set(savedIds);
      const next = new Set(savedIds);
      const willSave = !next.has(id);
      if (willSave) {
        next.add(id);
      } else {
        next.delete(id);
      }
      setSavedIds(next);
      saveIdSet(STORAGE_KEYS.savedIds, next, getBrowserStorage());
      showToast({
        message: willSave ? "Job saved" : "Removed from saved",
        tone: "info",
      });
      if (signedIn) {
        void postAccountSync({
          action: "toggle_job",
          jobId: id,
          state: willSave ? "saved" : null,
        }).then((result) => {
          if (!result) {
            setSavedIds(previous);
            saveIdSet(STORAGE_KEYS.savedIds, previous, getBrowserStorage());
            showToast({
              message: "Could not sync saved state. Reverted.",
              tone: "error",
            });
          }
        });
      }
    },
    [savedIds, showToast, signedIn],
  );

  const hideJob = useCallback(
    (id: string) => {
      const previous = new Set(hiddenIds);
      const next = new Set(hiddenIds);
      const willHide = !next.has(id);
      if (willHide) {
        next.add(id);
      } else {
        next.delete(id);
      }
      const index = visibleJobs.findIndex((job) => job.id === id);
      const nextJob =
        index >= 0
          ? (visibleJobs[index + 1] ?? visibleJobs[index - 1] ?? null)
          : null;
      const previousSelectedId = selectedId;
      setHiddenIds(next);
      saveIdSet(STORAGE_KEYS.hiddenIds, next, getBrowserStorage());

      if (willHide && id === selectedId) {
        const nextId = nextJob?.id ?? null;
        setSelectedId(nextId);
        syncSelectedJobUrl(nextId);
        if (!nextJob) {
          setInspectorOpen(false);
        }
      }

      if (willHide) {
        showToast({
          message: "Job hidden",
          tone: "info",
          undoLabel: "Undo",
          onUndo: () => {
            setHiddenIds(previous);
            saveIdSet(STORAGE_KEYS.hiddenIds, previous, getBrowserStorage());
            if (previousSelectedId === id) {
              setSelectedId(id);
              syncSelectedJobUrl(id);
            }
            if (signedIn) {
              void postAccountSync({
                action: "toggle_job",
                jobId: id,
                state: null,
              });
            }
          },
        });
      } else {
        showToast({ message: "Job unhidden", tone: "info" });
      }

      if (signedIn) {
        void postAccountSync({
          action: "toggle_job",
          jobId: id,
          state: willHide ? "hidden" : null,
        }).then((result) => {
          if (!result) {
            setHiddenIds(previous);
            saveIdSet(STORAGE_KEYS.hiddenIds, previous, getBrowserStorage());
            showToast({
              message: "Could not sync hidden state. Reverted.",
              tone: "error",
            });
          }
        });
      }
    },
    [hiddenIds, selectedId, showToast, signedIn, syncSelectedJobUrl, visibleJobs],
  );

  const applyJob = useCallback((job: JobRow) => {
    const safeUrl = safeHttpUrl(job.applyUrl);
    if (safeUrl && typeof window !== "undefined") {
      window.open(safeUrl, "_blank", "noopener,noreferrer");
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
        syncSelectedJobUrl(next.id);
        if (typeof document !== "undefined") {
          const row = document.querySelector<HTMLElement>(
            `[data-job-id="${CSS.escape(next.id)}"]`,
          );
          row?.scrollIntoView({ block: "nearest" });
        }
      }
    },
    [visibleJobs, selectedId, syncSelectedJobUrl],
  );

  const selectRadar = useCallback(
    (id: string) => {
      if (!id) {
        navigate("/");
        setView("all");
        setSelectedId(null);
        return;
      }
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
    const radar = addRadar(
      currentFilters,
      suggestRadarName(currentFilters),
      storage,
    );
    setRadars(getRadars(storage));
    setView("all");
    showToast({ message: `Saved radar "${radar.name}"`, tone: "info" });
    if (signedIn) {
      void postAccountSync({
        action: "add_radar",
        radar: {
          id: radar.id,
          name: radar.name,
          filters: radar.filters,
          createdAt: radar.createdAt,
        },
      });
    }
  }, [currentFilters, showToast, signedIn]);

  const deleteRadar = useCallback(
    (id: string) => {
      setRadars(removeRadar(id, getBrowserStorage()));
      if (signedIn) {
        void postAccountSync({ action: "delete_radar", radarId: id });
      }
    },
    [signedIn],
  );

  const clearHidden = useCallback(() => {
    setHiddenIds(clearHiddenIds(getBrowserStorage()));
    if (signedIn) {
      void postAccountSync({ action: "clear_hidden" });
    }
  }, [signedIn]);

  const toggleTheme = useCallback(() => {
    setTheme((previous) => {
      const next: ThemeMode = previous === "dark" ? "light" : "dark";
      saveTheme(next, getBrowserStorage());
      applyThemeClass(next);
      if (signedIn) {
        void postAccountSync({ action: "set_theme", theme: next });
      }
      return next;
    });
  }, [signedIn]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        typeof document !== "undefined" &&
        document.querySelector('[role="dialog"]')
      ) {
        return;
      }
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
        const isDesktop =
          typeof window !== "undefined" &&
          window.matchMedia("(min-width: 1024px)").matches;
        if (isDesktop && (inspectorOpen || selectedId)) {
          event.preventDefault();
          setInspectorOpen(false);
          setSelectedId(null);
          syncSelectedJobUrl(null);
        } else if (inspectorOpen) {
          event.preventDefault();
          setInspectorOpen(false);
        } else if (selectedId) {
          setSelectedId(null);
          syncSelectedJobUrl(null);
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
          syncSelectedJobUrl(selectedJob.id);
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
    syncSelectedJobUrl,
    toggleSave,
  ]);

  const notice = accountDeleted
    ? "Your account and all synced data were deleted."
    : authError
      ? authErrorMessage(authError)
      : null;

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
        user={user}
        isNavigating={isNavigating}
        isNavigatingProfile={
          isNavigating && navigation.location?.pathname === "/profile"
        }
        onSelectRadar={selectRadar}
        onSaveRadar={saveRadar}
        onDeleteRadar={deleteRadar}
        onViewChange={setView}
        onClearHidden={clearHidden}
        onToggleTheme={toggleTheme}
      />

      {notice && !noticeDismissed ? (
        <div
          role="status"
          className="mx-auto flex w-full max-w-[1600px] items-center gap-3 px-3 pt-2 sm:px-5"
        >
          <div className="flex flex-1 items-center gap-2 rounded-md border border-hairline bg-surface-1 px-3 py-1.5 text-xs text-body">
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 rounded-full bg-warn"
            />
            <span>{notice}</span>
          </div>
          <button
            type="button"
            onClick={() => setNoticeDismissed(true)}
            className="h-7 rounded-md border border-hairline bg-surface-1 px-2 font-mono text-[11px] text-muted hover:bg-surface-hover hover:text-heading"
          >
            Dismiss
          </button>
        </div>
      ) : null}

      <FilterBar
        filters={currentFilters}
        showReset={showFilterReset}
        searchInputRef={searchInputRef}
        sort={filters.sort}
        signedIn={signedIn}
        hasInterests={hasInterests}
        useInterests={filters.interests}
        interestSummary={interestSummary}
        facets={facets}
        loadFacets={loadFacets}
        initialTotal={total}
        parsedQuery={parsedQuery}
        nl={filters.nl}
      />

      <main className="mx-auto grid w-full max-w-[1600px] grid-cols-1 gap-3 px-3 pb-10 pt-3 sm:px-5 lg:grid-cols-[minmax(0,1fr)_minmax(22rem,28rem)] lg:items-start">
        <section
          aria-busy={isNavigating}
          className={`min-w-0 ${
            isNavigating ? "opacity-60 transition-opacity" : ""
          }`}
        >
          {view === "all" && visibleJobs.length > 0 ? (
            <p className="mb-2 font-mono text-[11px] tabular-nums text-muted">
              Showing {formatCount(rangeStart)}–{formatCount(rangeEnd)} of{" "}
              {formatCount(total)}{" "}
              {activeFilterCount > 0 ? "matching jobs" : "active jobs"}
              {hiddenOnPage > 0 ? ` (${formatCount(hiddenOnPage)} hidden on page)` : ""}
            </p>
          ) : view === "saved" && visibleJobs.length > 0 ? (
            <p className="mb-2 font-mono text-[11px] tabular-nums text-muted">
              Showing {formatCount(visibleJobs.length)} of{" "}
              {formatCount(savedIds.size)} saved jobs
              {savedIds.size > visibleJobs.length ? " on this page" : ""}
            </p>
          ) : view === "hidden" && visibleJobs.length > 0 ? (
            <p className="mb-2 font-mono text-[11px] tabular-nums text-muted">
              Showing {formatCount(visibleJobs.length)} of{" "}
              {formatCount(hiddenIds.size)} hidden jobs
              {hiddenIds.size > visibleJobs.length ? " on this page" : ""}
            </p>
          ) : null}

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
              matchScores={matchScores ?? undefined}
              pipelineStages={pipelineStages}
            />
          ) : (
            <EmptyState
              view={view}
              total={total}
              hiddenOnPage={hiddenOnPage}
              pageJobCount={jobs.length}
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
          onClose={() => {
            setInspectorOpen(false);
            if (
              typeof window !== "undefined" &&
              window.matchMedia("(min-width: 1024px)").matches
            ) {
              setSelectedId(null);
              syncSelectedJobUrl(null);
            }
          }}
          onToggleSave={toggleSave}
          onToggleHide={hideJob}
          matchScore={
            selectedJob && matchScores
              ? (matchScores[selectedJob.id] ?? null)
              : null
          }
          application={
            selectedJob
              ? (applicationsByJobId[selectedJob.id] ?? null)
              : null
          }
          feedbackSignal={
            selectedJob ? (feedbackByJob[selectedJob.id] ?? null) : null
          }
          activeProfile={activeProfile ?? null}
          signedIn={signedIn}
          onApplicationChange={handleApplicationChange}
          onFeedbackChange={handleFeedbackChange}
        />
      </main>

      {toast ? (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-4 right-4 z-50 flex items-center gap-3 rounded-md border border-hairline bg-surface-1 px-3 py-2 font-mono text-xs text-heading shadow-lg"
        >
          <span
            className={toast.tone === "error" ? "text-danger" : "text-body"}
          >
            {toast.message}
          </span>
          {toast.onUndo ? (
            <button
              type="button"
              onClick={() => {
                const fn = toast.onUndo;
                setToast(null);
                if (toastTimerRef.current) {
                  clearTimeout(toastTimerRef.current);
                }
                fn?.();
              }}
              className="rounded border border-accent bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent hover:bg-accent hover:text-accent-fg"
            >
              {toast.undoLabel ?? "Undo"}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function formatCount(value: number): string {
  return value.toLocaleString("en-US");
}

interface EmptyStateProps {
  view: RadarView;
  total: number;
  hiddenOnPage: number;
  pageJobCount: number;
  activeFilterCount: number;
  onBrowseAll: () => void;
}

function EmptyState({
  view,
  total,
  hiddenOnPage,
  pageJobCount,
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
          : total > 0 && hiddenOnPage >= pageJobCount && total > pageJobCount
            ? "All jobs on this page are hidden."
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
  if (filters.modes?.length) params.set("modes", filters.modes.join(","));
  if (filters.role) params.set("role", filters.role);
  if (filters.roles?.length) params.set("roles", filters.roles.join(","));
  if (filters.region) params.set("region", filters.region);
  if (filters.regions?.length) params.set("regions", filters.regions.join(","));
  if (filters.exp) params.set("exp", filters.exp);
  if (filters.exps?.length) params.set("exps", filters.exps.join(","));
  if (filters.sources?.length) params.set("sources", filters.sources.join(","));
  if (filters.tags) params.set("tags", filters.tags);
  if (filters.excludeTags?.length) {
    params.set("exclude_tags", filters.excludeTags.join(","));
  }
  if (filters.tagMode === "any") params.set("tag_mode", "any");
  if (filters.minSalary != null && filters.minSalary > 0) {
    params.set("min_salary", String(filters.minSalary));
  }
  if (filters.queries && filters.queries.length > 0) {
    params.set("queries", filters.queries.join(","));
  }
  if (filters.locations && filters.locations.length > 0) {
    params.set("locations", filters.locations.join(","));
  }
  if (filters.minMatchScore != null && filters.minMatchScore > 0) {
    params.set("min_match_score", String(filters.minMatchScore));
  }
  if (filters.nl) params.set("nl", "1");
  if (filters.days) params.set("days", String(filters.days));
  if (filters.salaryOnly) params.set("salary", "1");
  if (filters.interests) params.set("interests", "1");
  if (filters.sort === "newest") params.set("sort", "newest");
  else if (filters.sort === "salary_desc") params.set("sort", "salary_desc");
  else if (filters.sort === "best_match") params.set("sort", "best_match");
  if (targetPage > 1) params.set("page", String(targetPage));
  const query = params.toString();
  return query ? `/?${query}` : "/";
}
