import { useEffect, useMemo, useState } from "react";
import { Form, Link, redirect } from "react-router";
import { formatRelativeTime, formatSalary } from "../lib/format";
import {
  findRecommendedJobsForUser,
  loadUserInterests,
  loadUserSavedJobs,
  markInterestsChecked,
  normalizeUserInterests,
  saveUserInterests,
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
} from "../lib/radars";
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
  interests: UserInterests;
  syncState: UserSyncState;
  sessions: PublicSession[];
}

const ROLE_LABELS: Record<RoleCategory, string> = {
  backend: "Backend",
  frontend: "Frontend",
  fullstack: "Fullstack",
  mobile: "Mobile",
  devops: "DevOps",
  ai_ml: "AI / ML",
  security: "Security",
  data: "Data",
  product: "Product",
  other: "Other",
};

const MODE_LABELS: Record<WorkMode, string> = {
  remote: "Remote",
  hybrid: "Hybrid",
  onsite: "Onsite",
  unknown: "Unknown",
};

const REGION_LABELS: Record<Region, string> = {
  global: "Anywhere (Global)",
  us: "US / N. America",
  eu: "EU / UK / EMEA",
  india: "India",
  apac: "APAC",
  latam: "LATAM",
  other: "Other",
};

const EXPERIENCE_LABELS: Record<ExperienceLevel, string> = {
  internship: "Internship",
  entry: "Entry",
  junior_mid: "Junior / Mid",
  mid: "Mid",
  senior: "Senior",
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
};

const RECOMMENDATION_FILTERS = [
  { id: "all", label: "All matches" },
  { id: "new_discovery", label: "New discoveries" },
  { id: "new_company", label: "New companies" },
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

  const userId = session.user.id;
  const [savedJobs, recommendations, interests, syncState, sessions] =
    await Promise.all([
      loadUserSavedJobs(env, userId),
      findRecommendedJobsForUser(env, userId),
      loadUserInterests(env, userId),
      loadUserSyncState(env, userId),
      listUserSessions(env, userId),
    ]);

  context.cloudflare.ctx.waitUntil(markInterestsChecked(env, userId));

  return {
    user: toPublicUser(session.user),
    currentSessionId: session.session.id,
    oauthConfigured,
    authError,
    savedJobs,
    recommendations,
    interests,
    syncState,
    sessions,
  } satisfies SignedInData;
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
  const userId = session.user.id;

  switch (intent) {
    case "save_interests": {
      await saveUserInterests(env, userId, readInterestsFromForm(formData));
      return redirect("/profile");
    }
    case "import_from_radars": {
      const [existing, syncState] = await Promise.all([
        loadUserInterests(env, userId),
        loadUserSyncState(env, userId),
      ]);
      const merged = mergeRadarInterests(existing, syncState.radars);
      await saveUserInterests(env, userId, merged);
      return redirect("/profile");
    }
    case "save_job": {
      const jobId = String(formData.get("jobId") ?? "").trim();
      if (jobId) {
        await setUserJobState(env, userId, jobId, "saved");
      }
      return redirect("/profile");
    }
    case "unsave_job": {
      const jobId = String(formData.get("jobId") ?? "").trim();
      if (jobId) {
        await setUserJobState(env, userId, jobId, null);
      }
      return redirect("/profile");
    }
    case "hide_job": {
      const jobId = String(formData.get("jobId") ?? "").trim();
      if (jobId) {
        await setUserJobState(env, userId, jobId, "hidden");
      }
      return redirect("/profile");
    }
    case "update_profile": {
      const name = String(formData.get("name") ?? "").trim();
      const theme = String(formData.get("theme") ?? "");
      await updateUserProfile(env, userId, {
        name: name || undefined,
        theme: theme === "light" || theme === "dark" ? theme : undefined,
      });
      return redirect("/profile");
    }
    case "revoke_session": {
      const sessionId = String(formData.get("sessionId") ?? "").trim();
      if (sessionId && sessionId !== session.session.id) {
        await revokeUserSession(env, userId, sessionId);
      }
      return redirect("/profile");
    }
    case "revoke_other_sessions": {
      await revokeOtherUserSessions(env, userId, session.session.id);
      return redirect("/profile");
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
    default:
      return redirect("/profile");
  }
}

export default function Profile({ loaderData }: Route.ComponentProps) {
  const [recommendationFilter, setRecommendationFilter] =
    useState<RecommendationFilter>("all");
  const activeTheme = loaderData.user ? loaderData.syncState.theme : null;

  useEffect(() => {
    if (!activeTheme) {
      return;
    }
    applyThemeClass(activeTheme);
    saveTheme(activeTheme, getBrowserStorage());
  }, [activeTheme]);

  const recommendations = loaderData.user ? loaderData.recommendations : [];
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

  if (!loaderData.user) {
    return (
      <SignedOut
        oauthConfigured={loaderData.oauthConfigured}
        authError={loaderData.authError}
      />
    );
  }

  const {
    user,
    currentSessionId,
    savedJobs,
    interests,
    syncState,
    sessions,
  } = loaderData;

  return (
    <div className="min-h-screen bg-surface">
      <header className="sticky top-0 z-30 border-b border-hairline bg-surface/95 backdrop-blur">
        <div className="mx-auto flex w-full max-w-[1200px] flex-wrap items-center gap-3 px-3 py-2 sm:px-5">
          <Link
            to="/"
            className="font-mono text-[11px] font-semibold uppercase tracking-[0.28em] text-accent"
          >
            Jobot
          </Link>
          <span className="text-[11px] uppercase tracking-[0.2em] text-muted">
            Profile
          </span>
          <Link
            to="/"
            className="ml-auto inline-flex h-7 items-center rounded-md border border-hairline bg-surface-1 px-2.5 font-mono text-[11px] text-heading hover:bg-surface-hover"
          >
            ← Back to radar
          </Link>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1200px] space-y-4 px-3 py-4 sm:px-5">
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
            <Form method="post" action="/auth/logout">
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

        <section className="rounded-lg border border-hairline bg-surface-1">
          <div className="flex flex-wrap items-center gap-2 border-b border-hairline px-3 py-2">
            <h2 className="text-sm font-semibold text-heading">
              Recommended Jobs based on Interests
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

          {recommendations.length === 0 ? (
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
                <RecommendationRow key={entry.job.id} entry={entry} />
              ))}
            </ul>
          )}
        </section>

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
                <SavedJobRow key={entry.job.id} entry={entry} />
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-lg border border-hairline bg-surface-1">
          <div className="flex flex-wrap items-center gap-2 border-b border-hairline px-3 py-2">
            <h2 className="text-sm font-semibold text-heading">Interests</h2>
            <span className="ml-auto font-mono text-[10px] text-muted">
              last checked{" "}
              {interests.lastCheckedAt
                ? formatRelativeTime(interests.lastCheckedAt)
                : "never"}
            </span>
          </div>

          <Form method="post" className="space-y-3 p-3">
            <input type="hidden" name="intent" value="save_interests" />
            <div className="grid gap-3 sm:grid-cols-2">
              <CheckboxGroup
                legend="Roles"
                name="roles"
                options={ROLE_CATEGORIES}
                selected={interests.roles}
                labels={ROLE_LABELS}
              />
              <CheckboxGroup
                legend="Work Modes"
                name="workModes"
                options={WORK_MODES}
                selected={interests.workModes}
                labels={MODE_LABELS}
              />
              <CheckboxGroup
                legend="Regions"
                name="regions"
                options={REGIONS}
                selected={interests.regions}
                labels={REGION_LABELS}
              />
              <CheckboxGroup
                legend="Experience Levels"
                name="experienceLevels"
                options={EXPERIENCE_LEVELS}
                selected={interests.experienceLevels}
                labels={EXPERIENCE_LABELS}
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1 font-mono text-[10px] uppercase tracking-wide text-muted">
                Skills / Tags
                <input
                  name="skills"
                  defaultValue={interests.skills.join(", ")}
                  placeholder="typescript, rust, go"
                  className={fieldClass}
                />
              </label>
              <label className="flex flex-col gap-1 font-mono text-[10px] uppercase tracking-wide text-muted">
                Watched Companies
                <input
                  name="companies"
                  defaultValue={interests.companies.join(", ")}
                  placeholder="Acme, Globex"
                  className={fieldClass}
                />
              </label>
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-sm text-body">
              <input
                type="checkbox"
                name="salaryOnly"
                value="1"
                defaultChecked={interests.salaryOnly}
                className="h-3.5 w-3.5"
              />
              Only show roles with salary data
            </label>

            <button type="submit" className={accentButtonClass}>
              Save interests
            </button>
          </Form>

          {syncState.radars.length > 0 ? (
            <Form
              method="post"
              className="flex flex-wrap items-center gap-2 border-t border-hairline p-3"
            >
              <input type="hidden" name="intent" value="import_from_radars" />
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
              <input
                type="hidden"
                name="intent"
                value="revoke_other_sessions"
              />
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
                    <p className="font-mono text-[10px] tabular-nums text-muted">
                      last seen {formatRelativeTime(entry.lastSeenAt)} · created{" "}
                      {formatRelativeTime(entry.createdAt)}
                    </p>
                  </div>
                  {entry.id !== currentSessionId ? (
                    <Form method="post">
                      <input
                        type="hidden"
                        name="intent"
                        value="revoke_session"
                      />
                      <input
                        type="hidden"
                        name="sessionId"
                        value={entry.id}
                      />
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
              <Form
                method="post"
                className="mt-2 flex flex-wrap items-end gap-2"
              >
                <input type="hidden" name="intent" value="delete_account" />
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
            className="mt-4 inline-block font-mono text-[11px] text-muted underline underline-offset-2 hover:text-heading"
          >
            Back to jobs
          </Link>
        </section>
      </main>
    </div>
  );
}

function RecommendationRow({ entry }: { entry: RecommendedJob }) {
  const { job } = entry;
  const salary = formatSalary(job);
  const reasons = Array.from(new Set(entry.reasons));
  const isNew = entry.isNewSinceCheck || entry.isNewDiscovery;

  return (
    <li className="border-b border-hairline px-3 py-2.5 last:border-b-0">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-sm font-semibold text-heading">{job.title}</span>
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

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <a
          href={job.applyUrl}
          target="_blank"
          rel="noreferrer noopener"
          className="inline-flex h-7 items-center rounded-md border border-accent bg-accent-soft px-2.5 font-mono text-[11px] text-accent hover:bg-accent hover:text-accent-fg"
        >
          Apply ↗
        </a>
        <a
          href={job.sourceUrl || job.applyUrl}
          target="_blank"
          rel="noreferrer noopener"
          className={buttonClass}
        >
          Source ↗
        </a>
        <Form method="post">
          <input type="hidden" name="intent" value="save_job" />
          <input type="hidden" name="jobId" value={job.id} />
          <button type="submit" className={buttonClass}>
            Save
          </button>
        </Form>
        <Form method="post">
          <input type="hidden" name="intent" value="hide_job" />
          <input type="hidden" name="jobId" value={job.id} />
          <button type="submit" className={buttonClass}>
            Dismiss
          </button>
        </Form>
      </div>
    </li>
  );
}

function SavedJobRow({ entry }: { entry: SavedJobEntry }) {
  const { job } = entry;
  return (
    <li className="flex flex-wrap items-center gap-2 border-b border-hairline px-3 py-2 last:border-b-0">
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-heading">{job.title}</p>
        <p className="truncate font-mono text-[10px] text-muted">
          {job.company} · saved {formatRelativeTime(entry.savedAt)}
        </p>
      </div>
      <a
        href={job.applyUrl}
        target="_blank"
        rel="noreferrer noopener"
        className={buttonClass}
      >
        Apply ↗
      </a>
      <a
        href={job.sourceUrl || job.applyUrl}
        target="_blank"
        rel="noreferrer noopener"
        className={buttonClass}
      >
        Source ↗
      </a>
      <Form method="post">
        <input type="hidden" name="intent" value="unsave_job" />
        <input type="hidden" name="jobId" value={job.id} />
        <button type="submit" className={buttonClass}>
          Remove
        </button>
      </Form>
    </li>
  );
}

function CheckboxGroup<T extends string>({
  legend,
  name,
  options,
  selected,
  labels,
}: {
  legend: string;
  name: string;
  options: readonly T[];
  selected: readonly T[];
  labels: Record<T, string>;
}) {
  return (
    <fieldset className="rounded-md border border-hairline bg-surface p-2">
      <legend className="px-1 font-mono text-[10px] uppercase tracking-wide text-muted">
        {legend}
      </legend>
      <div className="mt-1 flex flex-wrap gap-1.5">
        {options.map((option) => (
          <label
            key={option}
            className="flex cursor-pointer items-center gap-1 rounded border border-hairline bg-surface-1 px-1.5 py-0.5 text-[11px] text-body has-[:checked]:border-accent has-[:checked]:bg-accent-soft has-[:checked]:text-accent"
          >
            <input
              type="checkbox"
              name={name}
              value={option}
              defaultChecked={selected.includes(option)}
              className="h-3 w-3"
            />
            {labels[option]}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function readInterestsFromForm(formData: FormData): UserInterests {
  return normalizeUserInterests({
    roles: formList(formData, "roles"),
    workModes: formList(formData, "workModes"),
    regions: formList(formData, "regions"),
    experienceLevels: formList(formData, "experienceLevels"),
    skills: splitList(String(formData.get("skills") ?? "")),
    companies: splitList(String(formData.get("companies") ?? "")),
    salaryOnly: formData.get("salaryOnly") === "1",
  });
}

function formList(formData: FormData, name: string): string[] {
  return formData.getAll(name).map((value) => String(value));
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

  for (const radar of radars) {
    const filters = radar.filters;
    if (filters.role) {
      roles.add(filters.role);
    }
    if (filters.mode) {
      workModes.add(filters.mode);
    }
    if (filters.region) {
      regions.add(filters.region);
    }
    if (filters.exp && filters.exp !== "beginner") {
      experienceLevels.add(filters.exp);
    }
    for (const tag of filters.tags) {
      skills.add(tag);
    }
  }

  return normalizeUserInterests({
    roles: Array.from(roles),
    workModes: Array.from(workModes),
    regions: Array.from(regions),
    experienceLevels: Array.from(experienceLevels),
    skills: Array.from(skills),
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

function formatReason(reason: string): string {
  if (reason.startsWith("radar:")) {
    return `Radar: ${reason.slice("radar:".length)}`;
  }
  return REASON_LABELS[reason] ?? reason;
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
