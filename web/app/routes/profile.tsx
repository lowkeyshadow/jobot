import { useEffect, useMemo, useRef, useState } from "react";
import {
  Form,
  Link,
  redirect,
  useActionData,
  useLocation,
  useNavigation,
  useRevalidator,
  useSearchParams,
} from "react-router";
import { formatRelativeTime, formatSalary, safeHttpUrl } from "../lib/format";
import type { JobFacets } from "../db/queries";
import {
  findInterestRecommendationsForUser,
  hasConfiguredInterests,
  loadUserInterests,
  loadUserSavedJobs,
  markInterestsChecked,
  normalizeUserInterests,
  saveUserInterests,
  type RecommendedCompany,
  type RecommendedJob,
  type SavedJobEntry,
  type UserInterests,
} from "../lib/interests";
import {
  clearSessionCookie,
  isSecureRequest,
  verifySameOrigin,
} from "../lib/google-oauth";
import {
  applyThemeClass,
  getBrowserStorage,
  saveTheme,
  type Radar,
  type RadarFilters,
} from "../lib/radars";
import { SuperDetailedTagsModal } from "../components/SuperDetailedTagsModal";
import { ProfileCareerTab } from "../components/ProfileCareerTab";
import { ProfilePipelineTab } from "../components/ProfilePipelineTab";
import {
  loadFeedbackAdjustments,
  type FeedbackProfileAdjustments,
  type JobFeedbackSignal,
} from "../lib/feedback";
import {
  scoreJobForCandidate,
  type CandidateProfile,
  type JobMatchScore,
} from "../lib/matching";
import {
  getPipelineCounts,
  listApplications,
  type JobApplicationRecord,
  type PipelineCounts,
} from "../lib/pipeline";
import {
  getDefaultCandidateProfile,
  listCandidateProfiles,
} from "../lib/profiles";
import {
  createUserApiKey,
  listUserApiKeys,
  revokeUserApiKey,
  type CreatedApiKey,
  type PublicApiKey,
} from "../lib/mcp/auth";
import {
  listUserOAuthConnections,
  revokeUserOAuthConnection,
  type OAuthConnection,
} from "../lib/mcp/oauth";
import {
  deleteUserAccount,
  getSessionFromRequest,
  listUserSessions,
  loadUserSyncState,
  revokeOtherUserSessions,
  revokeUserSession,
  setUserJobState,
  updateUserProfile,
  type PublicSession,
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
  EXPERIENCE_LEVELS,
  REGIONS,
  ROLE_CATEGORIES,
  WORK_MODES,
  type ExperienceLevel,
  type Region,
  type RoleCategory,
  type WorkMode,
} from "../lib/validation";
import type { Route } from "./+types/profile";

interface ProfileUser {
  id: string;
  name: string;
  email: string;
  avatarUrl: string;
}

interface SignedOutData {
  user: null;
  oauthConfigured: boolean;
  authError: string | null;
}

interface SignedInData {
  user: ProfileUser;
  currentSessionId: string;
  oauthConfigured: boolean;
  authError: string | null;
  savedJobs: SavedJobEntry[];
  recommendations: RecommendedJob[];
  recommendedCompanies: RecommendedCompany[];
  interests: UserInterests;
  syncState: UserSyncState;
  sessions: PublicSession[];
  apiKeys: PublicApiKey[];
  oauthConnections: OAuthConnection[];
  mcpUrl: string;
  profiles: CandidateProfile[];
  defaultProfile: CandidateProfile;
  applications: JobApplicationRecord[];
  pipelineCounts: PipelineCounts;
  feedbackAdjustments: FeedbackProfileAdjustments;
  matchScores: Record<string, JobMatchScore>;
}

type ProfileTab = "settings" | "recommended" | "saved" | "profiles" | "pipeline";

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

const MODE_LABELS: Record<WorkMode, string> = {
  remote: "Remote",
  hybrid: "Hybrid",
  onsite: "Onsite",
  unknown: "Unknown",
};

const REGION_LABELS: Record<string, string> = {
  global: "Anywhere (Global)",
  us: "US / N. America (PST-EST)",
  eu: "EU / UK / EMEA (CET/GMT)",
  india: "India (IST)",
  apac: "APAC",
  latam: "LATAM",
  other: "Other",
};

const EXPERIENCE_LABELS: Record<string, string> = {
  beginner: "0 yrs (Fresher & Intern)",
  internship: "Internship",
  fresher: "0 yrs / Fresher",
  entry: "0-1 yrs / Entry",
  junior_mid: "1-3 yrs",
  mid: "3-5 yrs",
  senior: "5+ yrs / Senior",
  unspecified: "Unspecified",
};

const REASON_LABELS: Record<string, string> = {
  role: "Role",
  work_mode: "Work mode",
  region: "Region",
  experience: "Experience",
  skills: "Skills",
  company: "Company",
  new_discovery: "New discovery",
  new_company: "New company",
  new_since_check: "New since check",
  geo_uncertain: "Geo unconfirmed",
  skills_missing: "Add technical skills",
  skills_excluded: "Exclude skills",
  region_mismatch: "Region mismatch",
  work_mode_mismatch: "Work mode mismatch",
  exp_missing: "Add experience",
  role_mismatch: "Role mismatch",
  company_mismatch: "Company mismatch",
};

const NO_STORE = { "cache-control": "no-store" } as const;

const RECOMMENDATION_FILTERS = [
  { id: "all", label: "All matches" },
  { id: "new_discovery", label: "New discoveries" },
  { id: "new_company", label: "New companies" },
  { id: "companies", label: "Recommended companies" },
] as const;

type RecommendationFilter = (typeof RECOMMENDATION_FILTERS)[number]["id"];

const fieldClass =
  "h-8 rounded-md border border-hairline bg-surface px-2 text-xs text-heading outline-none focus:border-accent";
const buttonClass =
  "inline-flex h-7 items-center rounded-md border border-hairline bg-surface-2 px-2.5 font-mono text-[11px] text-heading hover:bg-surface-hover";
const accentButtonClass =
  "inline-flex h-8 items-center rounded-md border border-accent bg-accent-soft px-3 text-sm font-medium text-accent hover:bg-accent hover:text-accent-fg";
const dangerButtonClass =
  "inline-flex h-8 items-center rounded-md border border-danger px-3 font-mono text-[11px] font-medium text-danger hover:bg-surface-hover";

export function headers() {
  return {
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
  };
}

export function meta() {
  return [{ title: "Jobot — Profile" }];
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = context.cloudflare.env;
  const url = new URL(request.url);
  const oauthConfigured = Boolean(
    env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.AUTH_SECRET,
  );
  const authError = url.searchParams.get("auth_error");

  const session = await getSessionFromRequest(
    request,
    env,
    context.cloudflare.ctx,
  );

  if (!session) {
    return { user: null, oauthConfigured, authError } satisfies SignedOutData;
  }

  const requestedTab = url.searchParams.get("tab");
  const skipRecommendations =
    requestedTab === "pipeline" ||
    requestedTab === "profiles" ||
    requestedTab === "saved";

  const userId = session.user.id;
  const mcpUrl = `${url.origin}/mcp`;
  const [
    savedJobs,
    interests,
    syncState,
    sessions,
    apiKeys,
    oauthConnections,
    profiles,
    defaultProfile,
    applications,
    pipelineCounts,
    feedbackAdjustments,
  ] = await Promise.all([
    loadUserSavedJobs(env, userId, { includeDescriptionHtml: false }),
    loadUserInterests(env, userId),
    loadUserSyncState(env, userId),
    listUserSessions(env, userId),
    listUserApiKeys(env, userId),
    listUserOAuthConnections(env, userId),
    listCandidateProfiles(env, userId),
    getDefaultCandidateProfile(env, userId),
    listApplications(env, userId),
    getPipelineCounts(env, userId),
    loadFeedbackAdjustments(env, userId),
  ]);

  const recommendationResult =
    !skipRecommendations && hasConfiguredInterests(interests)
      ? await findInterestRecommendationsForUser(env, userId, {
          includeDescriptionHtml: false,
          interests,
          radars: syncState.radars,
          profile: defaultProfile,
          feedbackAdjustments,
        })
      : { jobs: [], companies: [] };

  const matchScores: Record<string, JobMatchScore> = {};
  for (const entry of recommendationResult.jobs) {
    matchScores[entry.job.id] = scoreJobForCandidate(entry.job, defaultProfile, {
      feedbackAdjustments,
    });
  }

  if (!skipRecommendations) {
    context.cloudflare.ctx.waitUntil(markInterestsChecked(env, userId));
  }

  return {
    user: toPublicUser(session.user),
    currentSessionId: session.session.id,
    oauthConfigured,
    authError,
    savedJobs,
    recommendations: recommendationResult.jobs,
    recommendedCompanies: recommendationResult.companies,
    interests,
    syncState,
    sessions,
    apiKeys,
    oauthConnections,
    mcpUrl,
    profiles,
    defaultProfile,
    applications,
    pipelineCounts,
    feedbackAdjustments,
    matchScores,
  } satisfies SignedInData;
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

export async function clientAction({
  serverAction,
}: Route.ClientActionArgs) {
  invalidateRouteCache();
  return serverAction();
}

export async function action({ request, context }: Route.ActionArgs) {
  const env = context.cloudflare.env;

  if (!verifySameOrigin(request)) {
    return Response.json({ error: "invalid_origin" }, { status: 403 });
  }

  const session = await getSessionFromRequest(
    request,
    env,
    context.cloudflare.ctx,
  );

  if (!session) {
    return redirect("/auth/google?return_to=/profile");
  }

  const formData = await request.formData();
  const intent = String(formData.get("intent") ?? "");
  const tab = String(formData.get("tab") ?? "");
  const validTabs = new Set([
    "settings",
    "recommended",
    "saved",
    "profiles",
    "pipeline",
  ]);
  const activeTab = validTabs.has(tab) ? tab : null;

  const redirectWithTab = (path: string) => {
    if (activeTab) {
      return redirect(`${path}?tab=${activeTab}`);
    }
    return redirect(path);
  };

  const userId = session.user.id;

  switch (intent) {
    case "save_interests": {
      await saveUserInterests(env, userId, readInterestsFromForm(formData));
      return redirectWithTab("/profile");
    }
    case "import_from_radars": {
      const [existing, syncState] = await Promise.all([
        loadUserInterests(env, userId),
        loadUserSyncState(env, userId),
      ]);
      const merged = mergeRadarInterests(existing, syncState.radars);
      await saveUserInterests(env, userId, merged);
      return redirectWithTab("/profile");
    }
    case "save_job": {
      const jobId = String(formData.get("jobId") ?? "").trim();
      if (jobId) {
        await setUserJobState(env, userId, jobId, "saved");
      }
      return redirectWithTab("/profile");
    }
    case "unsave_job": {
      const jobId = String(formData.get("jobId") ?? "").trim();
      if (jobId) {
        await setUserJobState(env, userId, jobId, null);
      }
      return redirectWithTab("/profile");
    }
    case "hide_job": {
      const jobId = String(formData.get("jobId") ?? "").trim();
      if (jobId) {
        await setUserJobState(env, userId, jobId, "hidden");
      }
      return redirectWithTab("/profile");
    }
    case "update_profile": {
      const name = String(formData.get("name") ?? "").trim();
      const theme = String(formData.get("theme") ?? "");
      await updateUserProfile(env, userId, {
        name: name || undefined,
        theme: theme === "light" || theme === "dark" ? theme : undefined,
      });
      return redirectWithTab("/profile");
    }
    case "revoke_session": {
      const sessionId = String(formData.get("sessionId") ?? "").trim();
      if (sessionId && sessionId !== session.session.id) {
        await revokeUserSession(env, userId, sessionId);
      }
      return redirectWithTab("/profile");
    }
    case "revoke_other_sessions": {
      await revokeOtherUserSessions(env, userId, session.session.id);
      return redirectWithTab("/profile");
    }
    case "delete_account": {
      if (String(formData.get("confirm") ?? "") !== "DELETE") {
        return redirect("/profile?delete_error=confirm");
      }
      await deleteUserAccount(env, userId);
      const headers = new Headers();
      headers.append(
        "set-cookie",
        clearSessionCookie({ secure: isSecureRequest(request) }),
      );
      return redirect("/?account_deleted=1", { headers });
    }
    case "create_mcp_key": {
      const name = String(formData.get("name") ?? "").trim();
      if (!name) {
        return redirect("/profile");
      }
      const key = await createUserApiKey(env, userId, name);
      return Response.json({ ok: true, key }, { headers: NO_STORE });
    }
    case "revoke_mcp_key": {
      const keyId = String(formData.get("keyId") ?? "").trim();
      if (keyId) {
        await revokeUserApiKey(env, userId, keyId);
      }
      return redirectWithTab("/profile");
    }
    case "revoke_oauth_connection": {
      const tokenId = String(formData.get("tokenId") ?? "").trim();
      if (tokenId) {
        await revokeUserOAuthConnection(env, userId, tokenId);
      }
      return redirectWithTab("/profile");
    }
    default:
      return redirect("/profile");
  }
}

export default function Profile({ loaderData }: Route.ComponentProps) {
  if (loaderData.user === null) {
    return (
      <SignedOut
        oauthConfigured={loaderData.oauthConfigured}
        authError={loaderData.authError}
      />
    );
  }
  return <SignedInProfile loaderData={loaderData} />;
}

function SignedInProfile({ loaderData }: { loaderData: SignedInData }) {
  const [recommendationFilter, setRecommendationFilter] =
    useState<RecommendationFilter>("all");
  const [searchParams, setSearchParams] = useSearchParams();
  const deleteError = searchParams.get("delete_error");
  const navigation = useNavigation();
  const location = useLocation();
  const revalidator = useRevalidator();
  const isNavigating = navigation.state !== "idle";
  const isNavigatingBack =
    isNavigating && navigation.location?.pathname === "/";
  const routeKey = location.pathname + location.search;
  const revalidatedKeyRef = useRef<string | null>(null);
  const activeTheme = loaderData.user ? loaderData.syncState.theme : null;

  const activeTab: ProfileTab = (() => {
    const tab = searchParams.get("tab");
    if (
      tab === "recommended" ||
      tab === "saved" ||
      tab === "settings" ||
      tab === "profiles" ||
      tab === "pipeline"
    ) {
      return tab;
    }
    return "settings";
  })();

  const setActiveTab = (tab: ProfileTab) => {
    setSearchParams({ tab }, { replace: true });
  };

  const openTagsModal = async () => {
    setDraftRoles([...new Set(draftRoles)]);
    setDraftRegions([...new Set(draftRegions)]);
    setDraftExps([...new Set(draftExps)]);
    if (!facets && !facetsLoading) {
      setFacetsLoading(true);
      try {
        const response = await fetch("/api/facets");
        setFacets((response.ok ? (await response.json()) : null) as JobFacets | null);
      } finally {
        setFacetsLoading(false);
      }
    }
    setTagsModalOpen(true);
  };

  const applyTagsModal = (
    filters: Pick<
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
    >,
  ) => {
    const nextRoles = new Set<RoleCategory>();
    if (filters.role && ROLE_CATEGORIES.includes(filters.role as RoleCategory)) {
      nextRoles.add(filters.role as RoleCategory);
    }
    for (const role of filters.roles ?? []) {
      if (ROLE_CATEGORIES.includes(role as RoleCategory)) {
        nextRoles.add(role as RoleCategory);
      }
    }
    setDraftRoles(Array.from(nextRoles));

    const nextRegions = new Set<Region>();
    if (filters.region && REGIONS.includes(filters.region as Region)) {
      nextRegions.add(filters.region as Region);
    }
    for (const region of filters.regions ?? []) {
      if (REGIONS.includes(region as Region)) {
        nextRegions.add(region as Region);
      }
    }
    setDraftRegions(Array.from(nextRegions));

    const rawExps = new Set<string>();
    if (filters.exp) rawExps.add(filters.exp);
    for (const exp of filters.exps ?? []) {
      rawExps.add(exp);
    }
    const expandedExps = Array.from(rawExps).flatMap((e) =>
      e === "beginner" ? ["internship", "fresher"] : [e],
    );
    setDraftExps(
      Array.from(
        new Set(
          expandedExps.filter((e): e is ExperienceLevel =>
            EXPERIENCE_LEVELS.includes(e as ExperienceLevel),
          ),
        ),
      ),
    );

    setDraftSkills(filters.tags ?? []);
    setDraftExcludedSkills(filters.excludeTags ?? []);
    setTagsModalOpen(false);
  };

  useEffect(() => {
    if (revalidatedKeyRef.current && revalidatedKeyRef.current !== routeKey) {
      revalidatedKeyRef.current = null;
    }
    const cached = getCachedRouteData<typeof loaderData>(routeKey);
    if (!cached) {
      setCachedRouteData(routeKey, loaderData, getRouteCacheVersion());
      return;
    }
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

  useEffect(() => {
    if (!activeTheme) {
      return;
    }
    applyThemeClass(activeTheme);
    saveTheme(activeTheme, getBrowserStorage());
  }, [activeTheme]);

  const recommendations = loaderData.user ? loaderData.recommendations : [];
  const recommendedCompanies = loaderData.user
    ? loaderData.recommendedCompanies
    : [];
  const filteredRecommendations = useMemo(
    () =>
      recommendations.filter((entry) => {
        if (recommendationFilter === "new_discovery") {
          return entry.isNewDiscovery;
        }
        if (recommendationFilter === "new_company") {
          return entry.isNewCompany;
        }
        return true;
      }),
    [recommendations, recommendationFilter],
  );

  const {
    user,
    currentSessionId,
    savedJobs,
    interests,
    syncState,
    sessions,
    apiKeys,
    oauthConnections,
    mcpUrl,
    profiles,
    defaultProfile,
    applications,
    pipelineCounts,
    feedbackAdjustments,
    matchScores,
  } = loaderData;

  const pipelineTotal = Object.values(pipelineCounts).reduce(
    (sum, value) => sum + value,
    0,
  );

  const [draftRoles, setDraftRoles] = useState<RoleCategory[]>(interests.roles);
  const [draftWorkModes, setDraftWorkModes] = useState<WorkMode[]>(
    interests.workModes,
  );
  const [draftRegions, setDraftRegions] = useState<Region[]>(interests.regions);
  const [draftExps, setDraftExps] = useState<ExperienceLevel[]>(
    interests.experienceLevels,
  );
  const [draftSkills, setDraftSkills] = useState<string[]>(interests.skills);
  const [draftLearningSkills, setDraftLearningSkills] = useState<string[]>(
    interests.learningSkills ?? [],
  );
  const [draftExcludedSkills, setDraftExcludedSkills] = useState<string[]>(
    interests.excludedSkills,
  );
  const [draftCompanies, setDraftCompanies] = useState<string[]>(
    interests.companies,
  );
  const [draftSalaryOnly, setDraftSalaryOnly] = useState(interests.salaryOnly);
  const [tagsModalOpen, setTagsModalOpen] = useState(false);
  const [facets, setFacets] = useState<JobFacets | null>(null);
  const [facetsLoading, setFacetsLoading] = useState(false);

  useEffect(() => {
    setDraftCompanies(interests.companies);
    setDraftSalaryOnly(interests.salaryOnly);
  }, [interests]);

  const [apiKeyName, setApiKeyName] = useState("");
  const [apiKeyNameError, setApiKeyNameError] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<"url" | "key" | "error" | null>(
    null,
  );
  const [confirmRevokeKeyId, setConfirmRevokeKeyId] = useState<string | null>(
    null,
  );
  const [confirmRevokeTokenId, setConfirmRevokeTokenId] = useState<
    string | null
  >(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const copyToClipboard = async (value: string, target: "url" | "key") => {
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
    }
    try {
      await navigator.clipboard.writeText(value);
      setCopyStatus(target);
    } catch {
      setCopyStatus("error");
    }
    copyTimerRef.current = setTimeout(() => {
      setCopyStatus(null);
      copyTimerRef.current = null;
    }, 1500);
  };

  const savedJobIdSet = useMemo(
    () => new Set(savedJobs.map((entry) => entry.job.id)),
    [savedJobs],
  );
  const shortlistedJobIdSet = useMemo(
    () => new Set(applications.map((entry) => entry.jobId)),
    [applications],
  );

  const actionData = useActionData<{ ok: true; key: CreatedApiKey } | undefined>();
  const createdKey = actionData?.key ?? null;

  return (
    <div className="min-h-screen bg-surface">
      <header className="sticky top-0 z-30 border-b border-hairline bg-surface/95 backdrop-blur">
        <div className="mx-auto flex w-full max-w-[1200px] flex-wrap items-center gap-3 px-3 py-2 sm:px-5">
          <Link
            to="/"
            prefetch="intent"
            className="font-mono text-[11px] font-semibold uppercase tracking-[0.28em] text-accent"
          >
            Jobot
          </Link>
          <span className="text-[11px] uppercase tracking-[0.2em] text-muted">
            Profile
          </span>
          <Link
            to="/"
            prefetch="intent"
            aria-busy={isNavigatingBack}
            className={`ml-auto inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 font-mono text-[11px] hover:bg-surface-hover ${
              isNavigatingBack
                ? "border-accent bg-accent-soft text-accent"
                : "border-hairline bg-surface-1 text-heading"
            }`}
          >
            <span>← Back to radar</span>
            {isNavigatingBack ? (
              <span aria-hidden="true" className="animate-pulse">
                …
              </span>
            ) : null}
          </Link>
        </div>
      </header>

      <main
        aria-busy={isNavigating}
        className={`mx-auto w-full max-w-[1200px] space-y-4 px-3 py-4 sm:px-5 ${
          isNavigating ? "opacity-60 transition-opacity" : ""
        }`}
      >
        <section className="rounded-lg border border-hairline bg-surface-1 p-4">
          <div className="flex flex-wrap items-center gap-3">
            {user.avatarUrl ? (
              <img
                src={user.avatarUrl}
                alt=""
                className="h-11 w-11 shrink-0 rounded-full border border-hairline object-cover"
              />
            ) : (
              <span
                aria-hidden="true"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-accent bg-accent-soft font-mono text-sm font-semibold text-accent"
              >
                {userInitials(user)}
              </span>
            )}
            <div className="min-w-0">
              <h1 className="truncate text-lg font-semibold text-heading">
                {user.name || user.email}
              </h1>
              <p className="truncate text-sm text-muted">{user.email}</p>
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums text-muted">
              <span className="rounded border border-hairline bg-surface px-2 py-1">
                {savedJobs.length} saved
              </span>
              <span className="rounded border border-hairline bg-surface px-2 py-1">
                {recommendations.length} matches
              </span>
              <span className="rounded border border-hairline bg-surface px-2 py-1">
                {sessions.length} {sessions.length === 1 ? "session" : "sessions"}
              </span>
            </div>
            <Form
              method="post"
              action="/auth/logout"
              onSubmit={() => invalidateRouteCache()}
            >
              <button type="submit" className={buttonClass}>
                Sign out
              </button>
            </Form>
          </div>

          <Form
            method="post"
            className="mt-3 flex flex-wrap items-end gap-2 border-t border-hairline pt-3"
          >
            <input type="hidden" name="intent" value="update_profile" />
            <input type="hidden" name="tab" value={activeTab} />
            <label className="flex flex-col gap-1 font-mono text-[10px] uppercase tracking-wide text-muted">
              Display name
              <input
                name="name"
                defaultValue={user.name}
                maxLength={120}
                className={fieldClass}
              />
            </label>
            <label className="flex flex-col gap-1 font-mono text-[10px] uppercase tracking-wide text-muted">
              Theme
              <select
                name="theme"
                defaultValue={syncState.theme}
                onChange={(event) => {
                  const next = event.target.value === "light" ? "light" : "dark";
                  applyThemeClass(next);
                  saveTheme(next, getBrowserStorage());
                }}
                className={fieldClass}
              >
                <option value="dark">Dark</option>
                <option value="light">Light</option>
              </select>
            </label>
            <button type="submit" className={buttonClass}>
              Update profile
            </button>
          </Form>
        </section>

        <nav
          aria-label="Profile sections"
          className="flex flex-wrap items-center gap-1 rounded-lg border border-hairline bg-surface-1 p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "settings"}
            onClick={() => setActiveTab("settings")}
            className={`flex h-8 items-center gap-1.5 rounded-md px-3 font-mono text-[11px] font-medium ${
              activeTab === "settings"
                ? "bg-surface-2 text-heading"
                : "text-muted hover:text-heading"
            }`}
          >
            Settings &amp; Interests
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "recommended"}
            onClick={() => setActiveTab("recommended")}
            className={`flex h-8 items-center gap-1.5 rounded-md px-3 font-mono text-[11px] font-medium ${
              activeTab === "recommended"
                ? "bg-surface-2 text-heading"
                : "text-muted hover:text-heading"
            }`}
          >
            Recommended Jobs
            <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-accent-soft px-1.5 font-mono text-[10px] font-medium tabular-nums text-accent">
              {recommendations.length}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "saved"}
            onClick={() => setActiveTab("saved")}
            className={`flex h-8 items-center gap-1.5 rounded-md px-3 font-mono text-[11px] font-medium ${
              activeTab === "saved"
                ? "bg-surface-2 text-heading"
                : "text-muted hover:text-heading"
            }`}
          >
            Saved Jobs
            <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-accent-soft px-1.5 font-mono text-[10px] font-medium tabular-nums text-accent">
              {savedJobs.length}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "profiles"}
            onClick={() => setActiveTab("profiles")}
            className={`flex h-8 items-center gap-1.5 rounded-md px-3 font-mono text-[11px] font-medium ${
              activeTab === "profiles"
                ? "bg-surface-2 text-heading"
                : "text-muted hover:text-heading"
            }`}
          >
            Career Profiles
            <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-accent-soft px-1.5 font-mono text-[10px] font-medium tabular-nums text-accent">
              {profiles.length}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "pipeline"}
            onClick={() => setActiveTab("pipeline")}
            className={`flex h-8 items-center gap-1.5 rounded-md px-3 font-mono text-[11px] font-medium ${
              activeTab === "pipeline"
                ? "bg-surface-2 text-heading"
                : "text-muted hover:text-heading"
            }`}
          >
            Pipeline
            <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-accent-soft px-1.5 font-mono text-[10px] font-medium tabular-nums text-accent">
              {pipelineTotal}
            </span>
          </button>
        </nav>

        {activeTab === "recommended" && (
          <section className="rounded-lg border border-hairline bg-surface-1">
            <div className="flex flex-wrap items-center gap-2 border-b border-hairline px-3 py-2">
              <h2 className="text-sm font-semibold text-heading">
                Recommendations based on Interests
              </h2>
              <div
                role="tablist"
                aria-label="Recommendation filter"
                className="ml-auto flex items-center rounded-md border border-hairline bg-surface p-0.5"
              >
                {RECOMMENDATION_FILTERS.map((filter) => (
                  <button
                    key={filter.id}
                    type="button"
                    role="tab"
                    aria-selected={recommendationFilter === filter.id}
                    onClick={() => setRecommendationFilter(filter.id)}
                    className={`flex h-6 items-center rounded px-2 font-mono text-[11px] ${
                      recommendationFilter === filter.id
                        ? "bg-surface-2 text-heading"
                        : "text-muted hover:text-heading"
                    }`}
                  >
                    {filter.label}
                  </button>
                ))}
              </div>
            </div>

            {interests.skills.length === 0 &&
            defaultProfile.skills.length === 0 ? (
              <p
                role="status"
                className="mx-3 mt-3 rounded-md border border-warn bg-surface-2 px-3 py-2 text-xs text-warn"
              >
                Add technical skills for accurate matching in Settings &amp;
                Interests or your career profile.
              </p>
            ) : null}

            {recommendationFilter === "companies" ? (
              recommendedCompanies.length === 0 ? (
                <p className="px-3 py-4 text-sm text-body">
                  {recommendations.length === 0
                    ? "Add a few interests below to start matching companies."
                    : "No recommended companies yet. Adjust your interests below or check back after the nightly scrape."}
                </p>
              ) : (
                <ul className="m-0 list-none p-0">
                  {recommendedCompanies.map((entry) => (
                    <RecommendedCompanyRow
                      key={entry.companySlug || entry.company}
                      entry={entry}
                    />
                  ))}
                </ul>
              )
            ) : recommendations.length === 0 ? (
              <p className="px-3 py-4 text-sm text-body">
                Add a few interests below to start matching jobs.
              </p>
            ) : filteredRecommendations.length === 0 ? (
              <p className="px-3 py-4 text-sm text-body">
                No matches in this view yet. New roles appear after the nightly
                scrape.
              </p>
            ) : (
              <ul className="m-0 list-none p-0">
                {filteredRecommendations.map((entry) => (
                  <RecommendationRow
                    key={entry.job.id}
                    entry={entry}
                    activeTab={activeTab}
                    isSaved={savedJobIdSet.has(entry.job.id)}
                    isShortlisted={shortlistedJobIdSet.has(entry.job.id)}
                    matchScore={matchScores[entry.job.id]}
                    feedbackSignal={
                      feedbackAdjustments.perJobFeedback[entry.job.id]
                    }
                  />
                ))}
              </ul>
            )}
          </section>
        )}

        {activeTab === "saved" && (
          <section className="rounded-lg border border-hairline bg-surface-1">
            <div className="flex items-center gap-2 border-b border-hairline px-3 py-2">
              <h2 className="text-sm font-semibold text-heading">Saved Jobs</h2>
              <span className="font-mono text-[10px] tabular-nums text-muted">
                {savedJobs.length}
              </span>
            </div>
            {savedJobs.length === 0 ? (
              <p className="px-3 py-4 text-sm text-body">
                No saved jobs yet. Save a role from the radar or from
                recommendations above.
              </p>
            ) : (
              <ul className="m-0 list-none p-0">
                {savedJobs.map((entry) => (
                  <SavedJobRow key={entry.job.id} entry={entry} activeTab={activeTab} />
                ))}
              </ul>
            )}
          </section>
        )}

        {activeTab === "profiles" && (
          <ProfileCareerTab profiles={profiles} defaultProfile={defaultProfile} />
        )}

        {activeTab === "pipeline" && (
          <ProfilePipelineTab
            applications={applications}
            pipelineCounts={pipelineCounts}
          />
        )}

        {activeTab === "settings" && (
          <>
            <section id="interests" className="rounded-lg border border-hairline bg-surface-1">
              <div className="flex flex-wrap items-center gap-2 border-b border-hairline px-3 py-2">
                <h2 className="text-sm font-semibold text-heading">Interests</h2>
                <button
                  type="button"
                  disabled={facetsLoading}
                  onClick={openTagsModal}
                  className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 font-mono text-[11px] transition-colors ${
                    facetsLoading
                      ? "border-hairline bg-surface-1 text-muted cursor-not-allowed opacity-70"
                      : "border-accent bg-accent-soft text-accent hover:bg-accent hover:text-accent-fg"
                  }`}
                >
                  {facetsLoading ? "Loading facets…" : "# Super Detailed Tags"}
                </button>
                <span
                  className="ml-auto font-mono text-[10px] text-muted"
                  suppressHydrationWarning
                >
                  last checked{" "}
                  {interests.lastCheckedAt
                    ? formatRelativeTime(interests.lastCheckedAt)
                    : "never"}
                </span>
              </div>

              <Form method="post" className="space-y-3 p-3">
                <input type="hidden" name="intent" value="save_interests" />
                <input type="hidden" name="tab" value={activeTab} />

                <div className="flex items-center gap-2 mb-2">
                  <span className="font-mono text-[10px] uppercase tracking-wide text-muted">
                    Work mode
                  </span>
                  {WORK_MODES.map((mode) => {
                    const active = draftWorkModes.includes(mode);
                    return (
                      <button
                        key={mode}
                        type="button"
                        aria-pressed={active}
                        onClick={() =>
                          setDraftWorkModes(
                            active
                              ? draftWorkModes.filter((m) => m !== mode)
                              : [...draftWorkModes, mode],
                          )
                        }
                        className={`inline-flex h-6 items-center justify-center rounded border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                          active
                            ? "border-accent bg-accent-soft text-accent"
                            : "border-hairline bg-surface-2 text-heading hover:bg-surface-hover"
                        }`}
                      >
                        {MODE_LABELS[mode]}
                      </button>
                    );
                  })}
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <fieldset className="rounded-md border border-hairline bg-surface p-2">
                    <legend className="px-1 font-mono text-[10px] uppercase tracking-wide text-accent">
                      + With
                    </legend>
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      {draftRoles.map((role) => (
                        <span
                          key={role}
                          className="inline-flex items-center gap-1 rounded border border-accent bg-accent-soft px-2 py-0.5 font-mono text-[11px] text-accent"
                        >
                          {ROLE_LABELS[role]}
                          <button
                            type="button"
                            onClick={() =>
                              setDraftRoles(draftRoles.filter((r) => r !== role))
                            }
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
                          {REGION_LABELS[region]}
                          <button
                            type="button"
                            onClick={() =>
                              setDraftRegions(
                                draftRegions.filter((r) => r !== region),
                              )
                            }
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
                          {EXPERIENCE_LABELS[exp]}
                          <button
                            type="button"
                            onClick={() =>
                              setDraftExps(draftExps.filter((e) => e !== exp))
                            }
                            className="ml-0.5 flex h-4 w-4 items-center justify-center rounded text-[11px] text-accent hover:bg-surface-hover"
                            aria-label={`Remove experience ${EXPERIENCE_LABELS[exp]}`}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                      {draftSkills.map((skill) => (
                        <span
                          key={skill}
                          className="inline-flex items-center gap-1 rounded border border-accent bg-accent-soft px-2 py-0.5 font-mono text-[11px] text-accent"
                        >
                          {skill}
                          <button
                            type="button"
                            onClick={() =>
                              setDraftSkills(draftSkills.filter((s) => s !== skill))
                            }
                            className="ml-0.5 flex h-4 w-4 items-center justify-center rounded text-[11px] text-accent hover:bg-surface-hover"
                            aria-label={`Remove skill ${skill}`}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                      {draftRoles.length +
                        draftRegions.length +
                        draftExps.length +
                        draftSkills.length === 0 && (
                        <p className="text-xs text-muted">None selected</p>
                      )}
                    </div>
                  </fieldset>
                  <fieldset className="rounded-md border border-hairline bg-surface p-2">
                    <legend className="px-1 font-mono text-[10px] uppercase tracking-wide text-danger">
                      - Without
                    </legend>
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      {draftExcludedSkills.map((skill) => (
                        <span
                          key={skill}
                          className="inline-flex items-center gap-1 rounded border border-danger bg-surface-2 px-2 py-0.5 font-mono text-[11px] text-danger"
                        >
                          -{skill}
                          <button
                            type="button"
                            onClick={() =>
                              setDraftExcludedSkills(
                                draftExcludedSkills.filter((s) => s !== skill),
                              )
                            }
                            className="ml-0.5 flex h-4 w-4 items-center justify-center rounded text-[11px] text-danger hover:bg-surface-hover"
                            aria-label={`Remove exclusion ${skill}`}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                      {draftExcludedSkills.length === 0 && (
                        <p className="text-xs text-muted">None excluded</p>
                      )}
                    </div>
                  </fieldset>
                </div>

                <label className="flex flex-col gap-1 font-mono text-[10px] uppercase tracking-wide text-muted">
                  Watched Companies
                  <input
                    name="companies"
                    value={draftCompanies.join(", ")}
                    onChange={(event) =>
                      setDraftCompanies(splitList(event.target.value))
                    }
                    placeholder="Acme, Globex"
                    className={fieldClass}
                  />
                </label>

                <label className="flex cursor-pointer items-center gap-2 text-sm text-body">
                  <input
                    type="checkbox"
                    name="salaryOnly"
                    value="1"
                    checked={draftSalaryOnly}
                    onChange={(event) => setDraftSalaryOnly(event.target.checked)}
                    className="h-3.5 w-3.5"
                  />
                  Only show roles with salary data
                </label>

                {tagsModalOpen ? (
                  <SuperDetailedTagsModal
                    open={tagsModalOpen}
                    onClose={() => setTagsModalOpen(false)}
                    onApply={applyTagsModal}
                    facets={facets}
                    currentFilters={{
                      q: "",
                      mode: "",
                      modes: draftWorkModes,
                      role: "",
                      roles: draftRoles,
                      region: "",
                      regions: draftRegions,
                      exp: "",
                      exps: draftExps,
                      sources: [],
                      tags: draftSkills,
                      excludeTags: draftExcludedSkills,
                      tagMode: "any",
                      minSalary: undefined,
                      days: null,
                      salaryOnly: draftSalaryOnly,
                    }}
                    sort="remote_first"
                    useInterests={false}
                    initialTags={draftSkills}
                    initialExcludeTags={draftExcludedSkills}
                    initialTagMode="any"
                    initialTotal={0}
                    applyLabel="✓ Apply to Interests"
                    hideMatchMode={true}
                  />
                ) : null}

                <label className="flex flex-col gap-1 font-mono text-[10px] uppercase tracking-wide text-muted">
                  Learning skills (comma-separated)
                  <input
                    type="text"
                    value={draftLearningSkills.join(", ")}
                    onChange={(event) =>
                      setDraftLearningSkills(splitList(event.target.value))
                    }
                    placeholder="kubernetes, rust"
                    className={fieldClass}
                  />
                </label>

                <button type="submit" className={accentButtonClass}>
                  Save interests
                </button>

                <input type="hidden" name="roles" value={draftRoles.join(",")} />
                <input type="hidden" name="workModes" value={draftWorkModes.join(",")} />
                <input type="hidden" name="regions" value={draftRegions.join(",")} />
                <input type="hidden" name="experienceLevels" value={draftExps.join(",")} />
                <input type="hidden" name="skills" value={draftSkills.join(",")} />
                <input type="hidden" name="learningSkills" value={draftLearningSkills.join(",")} />
                <input type="hidden" name="excludedSkills" value={draftExcludedSkills.join(",")} />
              </Form>

              {syncState.radars.length > 0 ? (
                <Form
                  method="post"
                  className="flex flex-wrap items-center gap-2 border-t border-hairline p-3"
                >
                  <input type="hidden" name="intent" value="import_from_radars" />
                  <input type="hidden" name="tab" value={activeTab} />
                  <button type="submit" className={buttonClass}>
                    Import from Radars
                  </button>
                  <span className="font-mono text-[10px] text-muted">
                    {syncState.radars.length} custom{" "}
                    {syncState.radars.length === 1 ? "radar" : "radars"} available
                  </span>
                </Form>
              ) : null}
            </section>

            <section className="rounded-lg border border-hairline bg-surface-1">
              <div className="border-b border-hairline px-3 py-2">
                <h2 className="text-sm font-semibold text-heading">
                  Account &amp; Active Sessions
                </h2>
              </div>
              <div className="space-y-3 p-3">
                <Form method="post" className="flex flex-wrap items-center gap-2">
                  <input type="hidden" name="intent" value="revoke_other_sessions" />
                  <input type="hidden" name="tab" value={activeTab} />
                  <button
                    type="submit"
                    disabled={sessions.length <= 1}
                    className={`${buttonClass} disabled:cursor-not-allowed disabled:opacity-50`}
                  >
                    Sign out other sessions
                  </button>
                </Form>

                <ul className="m-0 list-none space-y-1.5 p-0">
                  {sessions.map((entry) => (
                    <li
                      key={entry.id}
                      className="flex flex-wrap items-center gap-2 rounded-md border border-hairline bg-surface px-2 py-1.5"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-mono text-[11px] text-body">
                          {entry.userAgent || "Unknown device"}
                          {entry.id === currentSessionId ? (
                            <span className="ml-1 text-accent">· this device</span>
                          ) : null}
                        </p>
                        <p
                          className="font-mono text-[10px] tabular-nums text-muted"
                          suppressHydrationWarning
                        >
                          last seen {formatRelativeTime(entry.lastSeenAt)} · created{" "}
                          {formatRelativeTime(entry.createdAt)}
                        </p>
                      </div>
                      {entry.id !== currentSessionId ? (
                        <Form method="post">
                          <input type="hidden" name="intent" value="revoke_session" />
                          <input type="hidden" name="sessionId" value={entry.id} />
                          <input type="hidden" name="tab" value={activeTab} />
                          <button type="submit" className={buttonClass}>
                            Revoke
                          </button>
                        </Form>
                      ) : null}
                    </li>
                  ))}
                </ul>

                <div className="rounded-md border border-hairline bg-surface p-3">
                  <h3 className="text-sm font-semibold text-danger">
                    Delete account
                  </h3>
                  <p className="mt-1 text-xs text-body">
                    This permanently removes your account, saved jobs, radars,
                    interests, and sessions.
                  </p>
                  {deleteError ? (
                    <p
                      role="alert"
                      className="mt-2 rounded-md border border-warn bg-surface px-3 py-2 text-xs text-warn"
                    >
                      Type DELETE to confirm account deletion.
                    </p>
                  ) : null}
                  <Form
                    method="post"
                    className="mt-2 flex flex-wrap items-end gap-2"
                  >
                    <input type="hidden" name="intent" value="delete_account" />
                    <input type="hidden" name="tab" value={activeTab} />
                    <label className="flex flex-col gap-1 font-mono text-[10px] uppercase tracking-wide text-muted">
                      Type DELETE to confirm
                      <input
                        name="confirm"
                        autoComplete="off"
                        placeholder="DELETE"
                        className={fieldClass}
                      />
                    </label>
                    <button type="submit" className={dangerButtonClass}>
                      Delete account
                    </button>
                  </Form>
                </div>
              </div>
            </section>

            <section className="rounded-lg border border-hairline bg-surface-1">
              <div className="border-b border-hairline px-3 py-2">
                <h2 className="text-sm font-semibold text-heading">
                  AI &amp; MCP Connectors
                </h2>
              </div>
              <div className="space-y-4 p-3">
                <div className="rounded-md border border-hairline bg-surface p-3">
                  <p className="font-mono text-[10px] uppercase tracking-wide text-muted">
                    Remote MCP URL
                  </p>
                  <div className="mt-1 flex items-center gap-2">
                    <span className="flex-1 truncate font-mono text-xs text-body">
                      {mcpUrl}
                    </span>
                    <button
                      type="button"
                      className={buttonClass}
                      onClick={() => {
                        void copyToClipboard(mcpUrl, "url");
                      }}
                    >
                      {copyStatus === "url" ? "Copied" : "Copy URL"}
                    </button>
                  </div>
                  {copyStatus === "url" ? (
                    <p
                      className="mt-1 font-mono text-[10px] text-accent"
                      role="status"
                      aria-live="polite"
                    >
                      MCP URL copied to clipboard.
                    </p>
                  ) : copyStatus === "error" ? (
                    <p
                      className="mt-1 font-mono text-[10px] text-danger"
                      role="status"
                      aria-live="polite"
                    >
                      Could not copy to clipboard.
                    </p>
                  ) : null}
                  <p className="mt-2 font-mono text-[11px] text-body break-all">
                    JOBOT_API_KEY={'<key>'} npx @jobot/mcp-server --url {mcpUrl}
                  </p>
                </div>

                <div className="rounded-md border border-hairline bg-surface p-3">
                  <div className="flex flex-wrap items-center gap-2 border-b border-hairline pb-2">
                    <h3 className="text-sm font-semibold text-heading">
                      API Keys
                    </h3>
                  </div>
                  <Form
                    method="post"
                    className="mt-3 flex flex-wrap items-end gap-2"
                    onSubmit={(event) => {
                      if (!apiKeyName.trim()) {
                        event.preventDefault();
                        setApiKeyNameError("API key name is required");
                      }
                    }}
                  >
                    <input type="hidden" name="intent" value="create_mcp_key" />
                    <input type="hidden" name="tab" value={activeTab} />
                    <label className="flex flex-col gap-1 font-mono text-[10px] uppercase tracking-wide text-muted">
                      Name
                      <input
                        name="name"
                        required
                        value={apiKeyName}
                        onChange={(event) =>
                          setApiKeyName(event.target.value)
                        }
                        maxLength={80}
                        className={fieldClass}
                      />
                    </label>
                    {apiKeyNameError ? (
                      <p
                        role="alert"
                        className="font-mono text-[10px] text-danger"
                      >
                        {apiKeyNameError}
                      </p>
                    ) : null}
                    <button type="submit" className={accentButtonClass}>
                      Create key
                    </button>
                  </Form>
                  {createdKey ? (
                    <div className="mt-3 rounded-md border border-hairline bg-surface p-3">
                      <p className="font-mono text-[10px] uppercase tracking-wide text-muted">
                        New API key (shown once)
                      </p>
                      <div className="mt-1 flex items-center gap-2">
                        <span className="flex-1 truncate font-mono text-xs text-body break-all">
                          {createdKey.token}
                        </span>
                        <button
                          type="button"
                          className={buttonClass}
                          onClick={() => {
                            void copyToClipboard(createdKey.token, "key");
                          }}
                        >
                          {copyStatus === "key" ? "Copied" : "Copy key"}
                        </button>
                      </div>
                      {copyStatus === "key" ? (
                        <p
                          className="mt-1 font-mono text-[10px] text-accent"
                          role="status"
                          aria-live="polite"
                        >
                          API key copied to clipboard.
                        </p>
                      ) : null}
                      <p className="mt-1 font-mono text-[10px] text-muted">
                        Prefix: {createdKey.keyPrefix}
                      </p>
                    </div>
                  ) : null}
                  <ul className="m-0 list-none mt-3 space-y-1 p-0">
                    {apiKeys.length === 0 ? (
                      <p className="px-3 py-2 text-xs text-muted">
                        No API keys yet. Create one to access the MCP server from
                        scripts or external clients.
                      </p>
                    ) : (
                      apiKeys.map((key) => (
                        <li
                          key={key.id}
                          className={`flex flex-wrap items-center gap-2 rounded-md border border-hairline bg-surface px-2 py-1.5 ${
                            key.revokedAt ? "opacity-60" : ""
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-mono text-[11px] text-body">
                              {key.name}
                              {key.revokedAt ? (
                                <span className="ml-1.5 rounded border border-hairline bg-surface-2 px-1 py-0.5 font-mono text-[9px] uppercase tracking-wide text-muted">
                                  Revoked
                                </span>
                              ) : null}
                            </p>
                            <p
                              className="font-mono text-[10px] tabular-nums text-muted"
                              suppressHydrationWarning
                            >
                              {key.keyPrefix} · created{" "}
                              {new Date(key.createdAt).toLocaleDateString()}
                              {key.revokedAt
                                ? ` · revoked ${new Date(key.revokedAt).toLocaleDateString()}`
                                : null}
                            </p>
                          </div>
                          {!key.revokedAt ? (
                            confirmRevokeKeyId === key.id ? (
                              <div className="flex items-center gap-1.5">
                                <Form
                                  method="post"
                                  onSubmit={() => setConfirmRevokeKeyId(null)}
                                >
                                  <input
                                    type="hidden"
                                    name="intent"
                                    value="revoke_mcp_key"
                                  />
                                  <input
                                    type="hidden"
                                    name="keyId"
                                    value={key.id}
                                  />
                                  <input
                                    type="hidden"
                                    name="tab"
                                    value={activeTab}
                                  />
                                  <button
                                    type="submit"
                                    className={dangerButtonClass}
                                  >
                                    Confirm revoke
                                  </button>
                                </Form>
                                <button
                                  type="button"
                                  onClick={() => setConfirmRevokeKeyId(null)}
                                  className={buttonClass}
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmRevokeKeyId(key.id)}
                                className={dangerButtonClass}
                              >
                                Revoke key
                              </button>
                            )
                          ) : null}
                        </li>
                      ))
                    )}
                  </ul>
                </div>

                <div className="rounded-md border border-hairline bg-surface p-3">
                  <div className="flex flex-wrap items-center gap-2 border-b border-hairline pb-2">
                    <h3 className="text-sm font-semibold text-heading">
                      Connected apps
                    </h3>
                  </div>
                  <ul className="m-0 list-none mt-2 space-y-1 p-0">
                    {oauthConnections.length === 0 ? (
                      <p className="px-3 py-2 text-xs text-muted">
                        No connected OAuth apps yet.
                      </p>
                    ) : (
                      oauthConnections.map((connection) => (
                        <li
                          key={connection.id}
                          className="flex flex-wrap items-center gap-2 rounded-md border border-hairline bg-surface px-2 py-1.5"
                        >
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-mono text-[11px] text-body">
                              {connection.clientName}
                            </p>
                            <p className="font-mono text-[10px] tabular-nums text-muted">
                              {connection.scope} · {connection.resource}
                            </p>
                          </div>
                          {confirmRevokeTokenId === connection.id ? (
                            <div className="flex items-center gap-1.5">
                              <Form
                                method="post"
                                onSubmit={() => setConfirmRevokeTokenId(null)}
                              >
                                <input
                                  type="hidden"
                                  name="intent"
                                  value="revoke_oauth_connection"
                                />
                                <input
                                  type="hidden"
                                  name="tokenId"
                                  value={connection.id}
                                />
                                <input
                                  type="hidden"
                                  name="tab"
                                  value={activeTab}
                                />
                                <button
                                  type="submit"
                                  className={dangerButtonClass}
                                >
                                  Confirm revoke
                                </button>
                              </Form>
                              <button
                                type="button"
                                onClick={() => setConfirmRevokeTokenId(null)}
                                className={buttonClass}
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                setConfirmRevokeTokenId(connection.id)
                              }
                              className={dangerButtonClass}
                            >
                              Revoke access
                            </button>
                          )}
                        </li>
                      ))
                    )}
                  </ul>
                </div>
              </div>
            </section>
          </>
        )}
      </main>
    </div>
  );
}

function SignedOut({
  oauthConfigured,
  authError,
}: {
  oauthConfigured: boolean;
  authError: string | null;
}) {
  return (
    <div className="min-h-screen bg-surface">
      <main className="mx-auto flex min-h-[70vh] w-full max-w-xl flex-col justify-center gap-4 px-4 py-10">
        <section className="rounded-lg border border-hairline bg-surface-1 p-6">
          <p className="font-mono text-[11px] uppercase tracking-[0.28em] text-accent">
            Account
          </p>
          <h1 className="mt-2 text-2xl font-semibold text-heading">
            Sign in to sync your radar
          </h1>
          <p className="mt-2 text-sm text-body">
            Save jobs, hide noise, and get personalized recommendations across
            devices.
          </p>

          {authError ? (
            <p className="mt-3 rounded-md border border-hairline bg-surface px-3 py-2 text-xs text-warn">
              {authErrorMessage(authError)}
            </p>
          ) : null}

          {oauthConfigured ? (
            <a
              href="/auth/google?return_to=/profile"
              className={`${accentButtonClass} mt-4`}
            >
              Continue with Google
            </a>
          ) : (
            <p className="mt-4 rounded-md border border-hairline bg-surface px-3 py-2 text-xs text-muted">
              Google sign-in is not configured for this deployment yet.
            </p>
          )}

          <Link
            to="/"
            prefetch="intent"
            className="mt-4 inline-block font-mono text-[11px] text-muted underline underline-offset-2 hover:text-heading"
          >
            Back to jobs
          </Link>
        </section>
      </main>
    </div>
  );
}

const FEEDBACK_CHIPS: Array<{
  signal: JobFeedbackSignal;
  label: string;
}> = [
  { signal: "relevant", label: "Relevant" },
  { signal: "too_experienced", label: "Too Experienced" },
  { signal: "too_junior", label: "Too Junior" },
  { signal: "wrong_tech", label: "Wrong Tech" },
  { signal: "wrong_location", label: "Wrong Location" },
  { signal: "not_relevant", label: "Not Relevant" },
];

function RecommendationRow({
  entry,
  activeTab,
  isSaved,
  isShortlisted,
  matchScore,
  feedbackSignal,
}: {
  entry: RecommendedJob;
  activeTab: ProfileTab;
  isSaved: boolean;
  isShortlisted: boolean;
  matchScore?: JobMatchScore;
  feedbackSignal?: JobFeedbackSignal;
}) {
  const { job } = entry;
  const salary = formatSalary(job);
  const geoBadge = geoBadgeForJob(job);
  const reasons = Array.from(new Set(entry.reasons));
  const topReasons = reasons.slice(0, 3);
  const isNew = entry.isNewSinceCheck || entry.isNewDiscovery;
  const applyHref = safeHttpUrl(job.applyUrl);
  const sourceHref = safeHttpUrl(job.sourceUrl || job.applyUrl);
  const revalidator = useRevalidator();
  const [shortlisting, setShortlisting] = useState(false);
  const [shortlistError, setShortlistError] = useState<string | null>(null);
  const [feedbackBusy, setFeedbackBusy] = useState<JobFeedbackSignal | null>(
    null,
  );
  const [feedbackNotice, setFeedbackNotice] = useState<string | null>(null);

  const shortlist = async () => {
    setShortlisting(true);
    setShortlistError(null);
    try {
      const response = await fetch("/api/pipeline", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jobId: job.id, stage: "shortlisted" }),
      });
      if (response.ok) {
        void revalidator.revalidate();
      } else {
        setShortlistError("Could not shortlist job.");
      }
    } catch {
      setShortlistError("Could not shortlist job.");
    } finally {
      setShortlisting(false);
    }
  };

  const sendFeedback = async (signal: JobFeedbackSignal) => {
    setFeedbackBusy(signal);
    setFeedbackNotice(null);
    try {
      const response = await fetch("/api/feedback", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jobId: job.id,
          signal,
          metadata: { source: "profile-recommended" },
        }),
      });
      if (response.ok) {
        setFeedbackNotice("Feedback saved.");
        void revalidator.revalidate();
      } else {
        setFeedbackNotice("Could not save feedback.");
      }
    } catch {
      setFeedbackNotice("Could not save feedback.");
    } finally {
      setFeedbackBusy(null);
    }
  };

  return (
    <li className="border-b border-hairline px-3 py-2.5 last:border-b-0">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-sm font-semibold text-heading">{job.title}</span>
        {matchScore ? (
          <span className="rounded border border-accent bg-accent-soft px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums text-accent">
            Overall {matchScore.overallMatch}%
          </span>
        ) : null}
        {matchScore ? (
          <span
            className={`rounded border border-hairline bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] ${
              (matchScore.eligibilityStatus as string) === "uncertain"
                ? "text-warn"
                : "text-body"
            }`}
          >
            {(matchScore.eligibilityStatus as string) === "uncertain"
              ? "needs verification"
              : matchScore.eligibilityStatus}
          </span>
        ) : null}
        {isNew ? (
          <span className="rounded border border-accent bg-accent-soft px-1 py-0.5 font-mono text-[9px] uppercase tracking-wide text-accent">
            NEW
          </span>
        ) : null}
        {entry.isNewCompany ? (
          <span className="rounded border border-hairline bg-surface-2 px-1 py-0.5 font-mono text-[9px] uppercase tracking-wide text-remote">
            NEW COMPANY
          </span>
        ) : null}
        {geoBadge ? (
          <span className={geoBadge.className}>{geoBadge.label}</span>
        ) : null}
      </div>

      <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-body">
        <span className="font-medium">{job.company}</span>
        <span aria-hidden="true" className="text-muted">
          ·
        </span>
        <span>{job.location}</span>
        {salary ? (
          <>
            <span aria-hidden="true" className="text-muted">
              ·
            </span>
            <span className="font-mono tabular-nums">{salary}</span>
          </>
        ) : null}
        {matchScore?.geoEligibility ? (
          <>
            <span aria-hidden="true" className="text-muted">
              ·
            </span>
            <span className="font-mono text-[10px] text-muted">
              Geo: {matchScore.geoEligibility}
            </span>
          </>
        ) : null}
      </p>

      {topReasons.length > 0 ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-1">
          {topReasons.map((reason) => (
            <span
              key={reason}
              className="rounded-sm bg-accent-soft px-1.5 py-0.5 font-mono text-[10px] text-accent"
            >
              {formatReason(reason)}
            </span>
          ))}
        </div>
      ) : null}

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <Link
          to={`/?job=${encodeURIComponent(job.id)}`}
          prefetch="intent"
          className={buttonClass}
        >
          Inspect
        </Link>
        {applyHref ? (
          <a
            href={applyHref}
            target="_blank"
            rel="noreferrer noopener"
            className="inline-flex h-7 items-center rounded-md border border-accent bg-accent-soft px-2.5 font-mono text-[11px] text-accent hover:bg-accent hover:text-accent-fg"
          >
            Apply ↗
          </a>
        ) : null}
        {sourceHref ? (
          <a
            href={sourceHref}
            target="_blank"
            rel="noreferrer noopener"
            className={buttonClass}
          >
            Source ↗
          </a>
        ) : null}
        <Form method="post">
          <input
            type="hidden"
            name="intent"
            value={isSaved ? "unsave_job" : "save_job"}
          />
          <input type="hidden" name="jobId" value={job.id} />
          <input type="hidden" name="tab" value={activeTab} />
          <button
            type="submit"
            aria-pressed={isSaved}
            className={
              isSaved
                ? "inline-flex h-7 items-center rounded-md border border-accent bg-accent-soft px-2.5 font-mono text-[11px] text-accent hover:bg-surface-hover"
                : buttonClass
            }
          >
            {isSaved ? "Saved" : "Save"}
          </button>
        </Form>
        <Form method="post">
          <input type="hidden" name="intent" value="hide_job" />
          <input type="hidden" name="jobId" value={job.id} />
          <input type="hidden" name="tab" value={activeTab} />
          <button type="submit" className={buttonClass}>
            Dismiss
          </button>
        </Form>
        {isShortlisted ? (
          <span
            className="inline-flex h-7 items-center rounded-md border border-accent bg-accent-soft px-2.5 font-mono text-[11px] text-accent"
            role="status"
          >
            Shortlisted
          </span>
        ) : (
          <button
            type="button"
            disabled={shortlisting}
            onClick={() => void shortlist()}
            className="inline-flex h-7 items-center rounded-md border border-accent bg-accent-soft px-2.5 font-mono text-[11px] text-accent hover:bg-accent hover:text-accent-fg"
          >
            {shortlisting ? "Shortlisting…" : "Shortlist"}
          </button>
        )}
        {shortlistError ? (
          <span
            className="font-mono text-[10px] text-danger"
            role="status"
            aria-live="polite"
          >
            {shortlistError}
          </span>
        ) : null}
      </div>

      <details className="mt-2 rounded-md border border-hairline bg-surface">
        <summary className="cursor-pointer select-none px-2 py-1.5 font-mono text-[11px] text-muted hover:text-heading">
          Match details &amp; feedback
        </summary>
        <div className="space-y-1.5 border-t border-hairline px-2 py-2">
          {matchScore ? (
            <>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] tabular-nums">
                <span className="text-body">
                  Skills {matchScore.skillsMatch}%
                </span>
                <span className="text-body">
                  Experience {matchScore.experienceMatch}%
                </span>
                <span className="text-body">
                  Location {matchScore.locationMatch}%
                </span>
              </div>
              {matchScore.eligibilityReason ? (
                <p className="font-mono text-[10px] text-muted">
                  {matchScore.eligibilityReason}
                </p>
              ) : null}
              {matchScore.scoreBreakdown ? (
                <p className="font-mono text-[10px] tabular-nums text-muted">
                  Role {matchScore.scoreBreakdown.role.points}/
                  {matchScore.scoreBreakdown.role.maxPoints}
                  {" · "}Skills {matchScore.scoreBreakdown.skills.points}/
                  {matchScore.scoreBreakdown.skills.maxPoints}
                  {" · "}Exp {matchScore.scoreBreakdown.experience.points}/
                  {matchScore.scoreBreakdown.experience.maxPoints}
                  {" · "}Geo {matchScore.scoreBreakdown.location.points}/
                  {matchScore.scoreBreakdown.location.maxPoints}
                  {" · "}Mode {matchScore.scoreBreakdown.workMode.points}/
                  {matchScore.scoreBreakdown.workMode.maxPoints}
                  {" · "}Fresh {matchScore.scoreBreakdown.freshness.points}/
                  {matchScore.scoreBreakdown.freshness.maxPoints}
                </p>
              ) : null}
              <p className="text-xs text-body">
                Missing required:{" "}
                {matchScore.missingRequiredSkills.length > 0
                  ? matchScore.missingRequiredSkills.join(", ")
                  : "none"}
              </p>
              <p className="text-xs text-body">
                Missing optional:{" "}
                {matchScore.missingOptionalSkills.length > 0
                  ? matchScore.missingOptionalSkills.join(", ")
                  : "none"}
              </p>
              {matchScore.learningAlignedSkills &&
              matchScore.learningAlignedSkills.length > 0 ? (
                <p className="text-xs text-accent">
                  Learning goals: {matchScore.learningAlignedSkills.join(", ")}
                </p>
              ) : null}
              {matchScore.missingRequirements.length > 0 ? (
                <p className="text-xs text-warn">
                  {matchScore.missingRequirements.join(" · ")}
                </p>
              ) : null}
              {matchScore.reasons.length > 0 ? (
                <div>
                  <p className="font-mono text-[10px] uppercase tracking-wide text-muted">
                    Match reasons
                  </p>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {matchScore.reasons.map((reason) => (
                      <span
                        key={reason}
                        className="rounded-sm bg-accent-soft px-1.5 py-0.5 font-mono text-[10px] text-accent"
                      >
                        {formatReason(reason)}
                      </span>
                    ))}
                  </div>
                </div>
              ) : null}
              {matchScore.matchedSkills.length > 0 ? (
                <p className="font-mono text-[10px] text-muted">
                  Matched skills: {matchScore.matchedSkills.join(", ")}
                </p>
              ) : null}
            </>
          ) : null}

          <div
            className="flex flex-wrap items-center gap-1 pt-1"
            aria-label="Recommendation feedback"
          >
            {FEEDBACK_CHIPS.map((chip) => {
              const active = feedbackSignal === chip.signal;
              return (
                <button
                  key={chip.signal}
                  type="button"
                  aria-pressed={active}
                  disabled={feedbackBusy === chip.signal}
                  onClick={() => void sendFeedback(chip.signal)}
                  className={`inline-flex h-6 items-center rounded border px-2 font-mono text-[11px] ${
                    active
                      ? "border-accent bg-accent-soft text-accent"
                      : "border-hairline bg-surface-2 text-heading hover:bg-surface-hover"
                  }`}
                >
                  {chip.label}
                </button>
              );
            })}
            {feedbackNotice ? (
              <span
                className="ml-1 font-mono text-[10px] text-muted"
                role="status"
                aria-live="polite"
              >
                {feedbackNotice}
              </span>
            ) : null}
          </div>
        </div>
      </details>
    </li>
  );
}

function RecommendedCompanyRow({ entry }: { entry: RecommendedCompany }) {
  const reasons = Array.from(new Set(entry.reasons));

  return (
    <li className="border-b border-hairline px-3 py-2.5 last:border-b-0">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-sm font-semibold text-heading">
          {entry.company}
        </span>
        {entry.isNewCompany ? (
          <span className="rounded border border-accent bg-accent-soft px-1 py-0.5 font-mono text-[9px] uppercase tracking-wide text-accent">
            NEW COMPANY
          </span>
        ) : null}
        {entry.isWatched ? (
          <span className="rounded border border-hairline bg-surface-2 px-1 py-0.5 font-mono text-[9px] uppercase tracking-wide text-remote">
            WATCHED
          </span>
        ) : null}
      </div>

      <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-body">
        <span>
          {entry.matchCount}{" "}
          {entry.matchCount === 1 ? "matching role" : "matching roles"}
        </span>
        <span aria-hidden="true" className="text-muted">
          ·
        </span>
        <span>
          {entry.workModes.map((mode) => MODE_LABELS[mode] ?? mode).join(", ")}
        </span>
        <span aria-hidden="true" className="text-muted">
          ·
        </span>
        <span>
          {entry.regions.map((region) => REGION_LABELS[region] ?? region).join(", ")}
        </span>
        <span aria-hidden="true" className="text-muted">
          ·
        </span>
        <span suppressHydrationWarning>
          latest {formatRelativeTime(entry.latestFirstSeenAt)}
        </span>
      </p>

      {reasons.length > 0 ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-1">
          {reasons.map((reason) => (
            <span
              key={reason}
              className="rounded-sm bg-accent-soft px-1.5 py-0.5 font-mono text-[10px] text-accent"
            >
              {formatReason(reason)}
            </span>
          ))}
        </div>
      ) : null}

      {entry.sampleJobs.length > 0 ? (
        <ul className="mt-2 m-0 list-none space-y-1 p-0">
          {entry.sampleJobs.map((sample) => {
            const sampleHref = safeHttpUrl(sample.job.applyUrl);
            if (!sampleHref) {
              return null;
            }
            return (
              <li key={sample.job.id}>
                <a
                  href={sampleHref}
                  target="_blank"
                  rel="noreferrer noopener"
                  className={buttonClass}
                >
                  {sample.job.title}
                </a>
              </li>
            );
          })}
        </ul>
      ) : null}

      <Link
        to={`/?q=${encodeURIComponent(entry.company)}&interests=1`}
        prefetch="intent"
        className="mt-2 inline-flex h-7 items-center rounded-md border border-hairline bg-surface-1 px-2.5 font-mono text-[11px] text-heading hover:bg-surface-hover"
      >
        View on radar →
      </Link>
    </li>
  );
}

function SavedJobRow({
  entry,
  activeTab,
}: {
  entry: SavedJobEntry;
  activeTab: ProfileTab;
}) {
  const { job } = entry;
  const geoBadge = geoBadgeForJob(job);
  const applyHref = safeHttpUrl(job.applyUrl);
  const sourceHref = safeHttpUrl(job.sourceUrl || job.applyUrl);
  return (
    <li className="flex flex-wrap items-center gap-2 border-b border-hairline px-3 py-2 last:border-b-0">
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-heading">{job.title}</p>
        <p
          className="truncate font-mono text-[10px] text-muted"
          suppressHydrationWarning
        >
          {job.company} · saved {formatRelativeTime(entry.savedAt)}
        </p>
        {geoBadge ? (
          <span className={geoBadge.className}>{geoBadge.label}</span>
        ) : null}
      </div>
      <Link
        to={`/?job=${encodeURIComponent(job.id)}`}
        prefetch="intent"
        className={buttonClass}
      >
        Inspect
      </Link>
      {applyHref ? (
        <a
          href={applyHref}
          target="_blank"
          rel="noreferrer noopener"
          className={buttonClass}
        >
          Apply ↗
        </a>
      ) : null}
      {sourceHref ? (
        <a
          href={sourceHref}
          target="_blank"
          rel="noreferrer noopener"
          className={buttonClass}
        >
          Source ↗
        </a>
      ) : null}
      <Form method="post">
        <input type="hidden" name="intent" value="unsave_job" />
        <input type="hidden" name="jobId" value={job.id} />
        <input type="hidden" name="tab" value={activeTab} />
        <button type="submit" className={buttonClass}>
          Remove
        </button>
      </Form>
    </li>
  );
}

function readInterestsFromForm(formData: FormData): UserInterests {
  return normalizeUserInterests({
    roles: formList(formData, "roles"),
    workModes: formList(formData, "workModes"),
    regions: formList(formData, "regions"),
    experienceLevels: formList(formData, "experienceLevels"),
    skills: splitList(formData.getAll("skills").join(",")),
    learningSkills: splitList(formData.getAll("learningSkills").join(",")),
    excludedSkills: splitList(formData.getAll("excludedSkills").join(",")),
    companies: splitList(formData.getAll("companies").join(",")),
    salaryOnly: formData.get("salaryOnly") === "1",
  });
}

function formList(formData: FormData, name: string): string[] {
  return formData
    .getAll(name)
    .flatMap((value) => String(value).split(","))
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function splitList(value: string): string[] {
  return value
    .split(/[\n,]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function mergeRadarInterests(
  existing: UserInterests,
  radars: readonly Radar[],
): UserInterests {
  const roles = new Set<RoleCategory>(existing.roles);
  const workModes = new Set<WorkMode>(existing.workModes);
  const regions = new Set<Region>(existing.regions);
  const experienceLevels = new Set<ExperienceLevel>(existing.experienceLevels);
  const skills = new Set<string>(existing.skills);
  const excludedSkills = new Set<string>(existing.excludedSkills);

  for (const radar of radars) {
    const filters = radar.filters;
    if (filters.role) {
      roles.add(filters.role);
    }
    for (const role of filters.roles ?? []) {
      roles.add(role);
    }
    if (filters.mode) {
      workModes.add(filters.mode);
    }
    for (const mode of filters.modes ?? []) {
      workModes.add(mode);
    }
    if (filters.region) {
      regions.add(filters.region);
    }
    for (const region of filters.regions ?? []) {
      regions.add(region);
    }
    if (filters.exp === "beginner") {
      experienceLevels.add("internship");
      experienceLevels.add("fresher");
    } else if (filters.exp) {
      experienceLevels.add(filters.exp);
    }
    for (const exp of filters.exps ?? []) {
      if (exp === "beginner") {
        experienceLevels.add("internship");
        experienceLevels.add("fresher");
      } else {
        experienceLevels.add(exp);
      }
    }
    for (const tag of filters.tags) {
      skills.add(tag);
    }
    for (const tag of filters.excludeTags ?? []) {
      excludedSkills.add(tag);
    }
  }

  return normalizeUserInterests({
    roles: Array.from(roles),
    workModes: Array.from(workModes),
    regions: Array.from(regions),
    experienceLevels: Array.from(experienceLevels),
    skills: Array.from(skills),
    excludedSkills: Array.from(excludedSkills),
    companies: existing.companies,
    salaryOnly: existing.salaryOnly,
  });
}

function toPublicUser(user: {
  id: string;
  name: string;
  email: string;
  avatarUrl: string;
}): ProfileUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    avatarUrl: user.avatarUrl,
  };
}

function userInitials(user: ProfileUser): string {
  const source = user.name.trim() || user.email;
  const parts = source.split(/[\s@._-]+/).filter(Boolean);
  const initials = parts
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("");
  return initials || "?";
}

const GEO_SCOPE_BADGE_LABELS: Record<string, string> = {
  remote_worldwide: "Worldwide remote",
  remote_india: "India remote",
  remote_us_only: "US only",
  remote_eu_only: "EU/UK only",
  remote_country_restricted: "Country restricted",
  remote_unknown: "Geo unconfirmed",
};

function geoBadgeForJob(
  job: { intelligenceJson?: string | null } | null | undefined,
): { label: string; className: string } | null {
  if (!job || typeof job.intelligenceJson !== "string") {
    return null;
  }
  let parsed: Record<string, unknown>;
  try {
    const value: unknown = JSON.parse(job.intelligenceJson);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return null;
    }
    parsed = value as Record<string, unknown>;
  } catch {
    return null;
  }
  const rawScope = parsed.geoScope ?? parsed.geo_scope;
  if (typeof rawScope !== "string") {
    return null;
  }
  const scope = rawScope.trim().toLowerCase();
  const label = GEO_SCOPE_BADGE_LABELS[scope];
  if (!label) {
    return null;
  }
  const tone = scope === "remote_unknown" ? "text-warn" : "text-body";
  return {
    label,
    className: `rounded border border-hairline bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] ${tone}`,
  };
}

function formatReason(reason: string): string {
  if (reason.startsWith("radar:")) {
    return `Radar: ${reason.slice("radar:".length)}`;
  }
  const label = REASON_LABELS[reason];
  if (label) {
    return label;
  }
  if (!reason.includes("_")) {
    return reason;
  }
  return reason
    .split(/[_.\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function authErrorMessage(code: string): string {
  switch (code) {
    case "oauth_not_configured":
      return "Google sign-in is not configured for this deployment yet.";
    case "access_denied":
      return "Sign-in was cancelled before it completed.";
    case "invalid_state":
      return "The sign-in request expired. Please try again.";
    default:
      return "We could not complete Google sign-in. Please try again.";
  }
}
