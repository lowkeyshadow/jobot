import { useEffect, useMemo, useRef, useState } from "react";
import type { JobRow } from "../db/schema";
import { parseJobIntelligence } from "../lib/jobIntel";
import {
  formatExperienceLabel,
  formatRelativeTime,
  formatSalary,
  formatUtcDate,
  safeHttpUrl,
  sanitizeHtml,
} from "../lib/format";
import type { CandidateProfile, JobMatchScore } from "../lib/matching";
import type { JobApplicationRecord, PipelineStage } from "../lib/pipeline";
import type { JobFeedbackSignal } from "../lib/feedback";
import type { ResumeJobAnalysis } from "../lib/resumeAnalysis";

interface JobDetailInspectorProps {
  job: JobRow | null;
  open: boolean;
  saved: boolean;
  hidden: boolean;
  onClose: () => void;
  onToggleSave: (id: string) => void;
  onToggleHide: (id: string) => void;
  matchScore?: JobMatchScore | null;
  application?: JobApplicationRecord | null;
  feedbackSignal?: JobFeedbackSignal | null;
  activeProfile?: CandidateProfile | null;
  signedIn?: boolean;
  onApplicationChange?: (
    jobId: string,
    application: JobApplicationRecord | null,
  ) => void;
  onFeedbackChange?: (
    jobId: string,
    signal: JobFeedbackSignal | null,
  ) => void;
}

interface PipelinePatch {
  stage?: PipelineStage;
  appliedAt?: string | null;
  followUpAt?: string | null;
  recruiterName?: string;
  recruiterContact?: string;
  notes?: string;
  rejectionReason?: string;
}

const PIPELINE_STAGE_OPTIONS: ReadonlyArray<{
  value: PipelineStage;
  label: string;
}> = [
  { value: "shortlisted", label: "Shortlisted" },
  { value: "applied", label: "Applied" },
  { value: "assessment", label: "Assessment" },
  { value: "interviewing", label: "Interviewing" },
  { value: "offer", label: "Offer" },
  { value: "rejected", label: "Rejected" },
];

const FEEDBACK_OPTIONS: ReadonlyArray<{
  signal: JobFeedbackSignal;
  label: string;
}> = [
  { signal: "relevant", label: "Relevant" },
  { signal: "not_relevant", label: "Not Relevant" },
  { signal: "too_experienced", label: "Too Experienced" },
  { signal: "too_junior", label: "Too Junior" },
  { signal: "wrong_tech", label: "Wrong Tech" },
  { signal: "wrong_location", label: "Wrong Location" },
  { signal: "already_applied", label: "Already Applied" },
];

const descriptionCache = new Map<string, string>();

const GEO_SCOPE_PILL_LABELS: Record<string, string> = {
  remote_worldwide: "Worldwide remote",
  remote_india: "India remote",
  remote_us_only: "US only",
  remote_eu_only: "EU/UK only",
  remote_country_restricted: "Country restricted",
  remote_unknown: "Remote · Geo unconfirmed",
};

const SOURCE_LABELS: Record<string, string> = {
  yc: "YC",
  hn: "Hacker News",
  wwr: "We Work Remotely",
  remoteok: "Remote OK",
  simplify_newgrad: "Simplify New Grad",
  simplify_internships: "Simplify Internships",
  speedyapply: "SpeedyApply",
  vanshb: "Vanshb",
  cryptocurrencyjobs: "Cryptocurrency Jobs",
  cryptojobslist: "CryptoJobsList",
  workingnomads: "Working Nomads",
  japandev: "Japan Dev",
  web3career: "Web3.career",
};

function formatSourceLabel(source: string): string {
  const key = source.trim().toLowerCase();
  if (SOURCE_LABELS[key]) {
    return SOURCE_LABELS[key];
  }
  return key
    .split(/[_-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function toDateInputValue(value: string | null | undefined): string {
  if (!value) {
    return "";
  }
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    return trimmed.slice(0, 10);
  }
  return "";
}

function geoScopePillLabel(geoScope: string | null): string | null {
  if (!geoScope) {
    return null;
  }
  return GEO_SCOPE_PILL_LABELS[geoScope.trim().toLowerCase()] ?? null;
}

function getQualityFlags(job: JobRow): string[] {
  const intelligence = parseJobIntelligence(job);
  const raw = intelligence.raw;
  const flags = new Set<string>(intelligence.qualitySignals);
  const rawSalaryStatus = raw.salaryStatus ?? raw.salary_status;
  if (
    (typeof rawSalaryStatus === "string" &&
      rawSalaryStatus.toLowerCase() === "unpaid") ||
    raw.unpaid === true ||
    raw.is_unpaid === true ||
    flags.has("unpaid")
  ) {
    flags.add("unpaid");
  }
  if (
    raw.suspicious === true ||
    raw.suspicious_fee === true ||
    (typeof job.qualityScore === "number" && job.qualityScore < 30)
  ) {
    flags.add("suspicious");
  }
  const warnings: string[] = [];
  if (flags.has("unpaid")) {
    warnings.push("unpaid");
  }
  if (
    flags.has("suspicious") ||
    Array.from(flags).some(
      (flag) => flag.includes("suspicious") || flag.includes("fee"),
    )
  ) {
    warnings.push("suspicious");
  }
  return warnings;
}

export function JobDetailInspector({
  job,
  open,
  saved,
  hidden,
  onClose,
  onToggleSave,
  onToggleHide,
  matchScore,
  application,
  feedbackSignal,
  activeProfile,
  signedIn = false,
  onApplicationChange,
  onFeedbackChange,
}: JobDetailInspectorProps) {
  const safeDescription = useMemo(
    () => (job ? sanitizeHtml(job.descriptionHtml) : ""),
    [job],
  );

  const intelligence = useMemo(
    () => (job ? parseJobIntelligence(job) : null),
    [job],
  );
  const qualityFlags = useMemo(
    () => (job ? getQualityFlags(job) : []),
    [job],
  );
  const salaryStatus = useMemo(() => {
    if (!job) {
      return null;
    }
    if (job.salaryMin != null || job.salaryMax != null) {
      return "listed";
    }
    const raw = intelligence?.raw ?? {};
    const rawStatus = raw.salaryStatus ?? raw.salary_status;
    if (
      (typeof rawStatus === "string" &&
        rawStatus.toLowerCase() === "unpaid") ||
      raw.unpaid === true ||
      raw.is_unpaid === true ||
      intelligence?.qualitySignals.includes("unpaid")
    ) {
      return "unpaid";
    }
    return null;
  }, [job, intelligence]);

  const [r2Description, setR2Description] = useState<string | null>(null);
  const [descriptionLoading, setDescriptionLoading] = useState(false);
  const [descriptionError, setDescriptionError] = useState<string | null>(null);
  const [copiedState, setCopiedState] = useState<"idle" | "copied" | "error">("idle");
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [pipelineError, setPipelineError] = useState<string | null>(null);
  const [pipelineStatus, setPipelineStatus] = useState<string | null>(null);
  const [savingStage, setSavingStage] = useState(false);
  const [savingDetails, setSavingDetails] = useState(false);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [feedbackStatus, setFeedbackStatus] = useState<string | null>(null);
  const [savingFeedback, setSavingFeedback] = useState(false);
  const [recruiterName, setRecruiterName] = useState("");
  const [recruiterContact, setRecruiterContact] = useState("");
  const [followUpAt, setFollowUpAt] = useState("");
  const [notes, setNotes] = useState("");
  const [rejectionReason, setRejectionReason] = useState("");
  const [resumeAnalysis, setResumeAnalysis] = useState<ResumeJobAnalysis | null>(
    null,
  );
  const [resumeLoading, setResumeLoading] = useState(false);
  const [resumeError, setResumeError] = useState<string | null>(null);

  useEffect(() => {
    setPipelineError(null);
    setPipelineStatus(null);
    setFeedbackError(null);
    setFeedbackStatus(null);
    setResumeAnalysis(null);
    setResumeError(null);
    setResumeLoading(false);
    setCopiedState("idle");
  }, [job?.id]);

  useEffect(() => {
    setRecruiterName(application?.recruiterName ?? "");
    setRecruiterContact(application?.recruiterContact ?? "");
    setFollowUpAt(toDateInputValue(application?.followUpAt));
    setNotes(application?.notes ?? "");
    setRejectionReason(application?.rejectionReason ?? "");
  }, [
    job?.id,
    application?.recruiterName,
    application?.recruiterContact,
    application?.followUpAt,
    application?.notes,
    application?.rejectionReason,
  ]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const r2DescriptionHtml = useMemo(
    () => (r2Description ? sanitizeHtml(r2Description) : ""),
    [r2Description],
  );
  const effectiveDescription = safeDescription || r2DescriptionHtml;

  const descriptionFetchId =
    job && !job.descriptionHtml && job.descriptionKey
      ? job.id
      : null;

  useEffect(() => {
    if (!descriptionFetchId) {
      setR2Description(null);
      setDescriptionLoading(false);
      setDescriptionError(null);
      return;
    }
    let cancelled = false;
    const cached = descriptionCache.get(descriptionFetchId);
    if (cached !== undefined) {
      setR2Description(cached);
      setDescriptionLoading(false);
      setDescriptionError(null);
      return;
    }
    setR2Description(null);
    setDescriptionLoading(true);
    setDescriptionError(null);
    fetch(
      `/api/job-description?id=${encodeURIComponent(descriptionFetchId)}`,
    )
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`description fetch failed: ${response.status}`);
        }
        const data = (await response.json()) as {
          description_html?: unknown;
        };
        if (cancelled || typeof data.description_html !== "string") {
          return;
        }
        const descriptionHtml = data.description_html;
        descriptionCache.set(descriptionFetchId, descriptionHtml);
        setR2Description(descriptionHtml);
        setDescriptionLoading(false);
      })
      .catch(() => {
        if (!cancelled) {
          setR2Description(null);
          setDescriptionLoading(false);
          setDescriptionError("Could not load full description. Showing summary.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [descriptionFetchId]);

  const submitPipeline = async (
    patch: PipelinePatch,
    setBusy: (busy: boolean) => void,
  ) => {
    if (!job || !signedIn) {
      return;
    }
    setPipelineError(null);
    setPipelineStatus(null);
    const previous = application ?? null;
    const now = new Date().toISOString();
    const nextStage = patch.stage ?? previous?.stage ?? "shortlisted";
    const optimistic: JobApplicationRecord = {
      userId: previous?.userId ?? "",
      jobId: job.id,
      profileId: previous?.profileId ?? activeProfile?.id ?? null,
      stage: nextStage,
      appliedAt:
        patch.appliedAt !== undefined
          ? patch.appliedAt
          : previous?.appliedAt ??
            (nextStage !== "shortlisted" && nextStage !== "discovered"
              ? now
              : null),
      followUpAt:
        patch.followUpAt !== undefined
          ? patch.followUpAt
          : previous?.followUpAt ?? null,
      recruiterName: patch.recruiterName ?? previous?.recruiterName ?? "",
      recruiterContact:
        patch.recruiterContact ?? previous?.recruiterContact ?? "",
      notes: patch.notes ?? previous?.notes ?? "",
      rejectionReason:
        patch.rejectionReason ?? previous?.rejectionReason ?? "",
      jobSnapshot: previous?.jobSnapshot ?? {},
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
    };
    onApplicationChange?.(job.id, optimistic);
    setBusy(true);
    try {
      const response = await fetch("/api/pipeline", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jobId: job.id, ...patch }),
      });
      const payload = (await response.json().catch(() => null)) as
        | {
            ok?: boolean;
            application?: JobApplicationRecord;
            error?: string;
          }
        | null;
      if (!response.ok || !payload?.application) {
        throw new Error(payload?.error ?? "Unable to save pipeline");
      }
      onApplicationChange?.(job.id, payload.application);
      setPipelineStatus("Pipeline saved");
    } catch (error) {
      onApplicationChange?.(job.id, previous);
      setPipelineError(
        error instanceof Error ? error.message : "Unable to save pipeline",
      );
    } finally {
      setBusy(false);
    }
  };

  const submitFeedback = async (signal: JobFeedbackSignal) => {
    if (!job || !signedIn) {
      return;
    }
    setFeedbackError(null);
    setFeedbackStatus(null);
    const previous = feedbackSignal ?? null;
    onFeedbackChange?.(job.id, signal);
    setSavingFeedback(true);
    try {
      const response = await fetch("/api/feedback", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jobId: job.id, signal }),
      });
      const payload = (await response.json().catch(() => null)) as
        | {
            ok?: boolean;
            feedback?: { signal?: JobFeedbackSignal };
            error?: string;
          }
        | null;
      if (!response.ok || !payload?.ok) {
        throw new Error(payload?.error ?? "Unable to save feedback");
      }
      onFeedbackChange?.(job.id, payload.feedback?.signal ?? signal);
      setFeedbackStatus("Feedback saved");
    } catch (error) {
      onFeedbackChange?.(job.id, previous);
      setFeedbackError(
        error instanceof Error ? error.message : "Unable to save feedback",
      );
    } finally {
      setSavingFeedback(false);
    }
  };

  const analyzeResumeFit = async () => {
    if (!job || !signedIn) {
      return;
    }
    setResumeError(null);
    setResumeLoading(true);
    try {
      const body: Record<string, unknown> = { jobId: job.id };
      if (activeProfile?.id) {
        body.profileId = activeProfile.id;
      }
      const response = await fetch("/api/resume/analyze", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = (await response.json().catch(() => null)) as
        | {
            ok?: boolean;
            analysis?: ResumeJobAnalysis;
            error?: string;
          }
        | null;
      if (!response.ok || !payload?.analysis) {
        throw new Error(payload?.error ?? "Unable to analyze resume fit");
      }
      setResumeAnalysis(payload.analysis);
    } catch (error) {
      setResumeError(
        error instanceof Error
          ? error.message
          : "Unable to analyze resume fit",
      );
    } finally {
      setResumeLoading(false);
    }
  };

  const safeApplyUrl = job ? safeHttpUrl(job.applyUrl) : null;
  const attributionUrl = job
    ? safeHttpUrl(job.sourceUrl) ?? safeApplyUrl
    : null;
  const sourceLabel = job ? formatSourceLabel(job.source) : "";

  const copyJobLink = async () => {
    if (!job || typeof window === "undefined") {
      return;
    }
    const url = new URL(window.location.href);
    url.searchParams.set("job", job.id);
    const shareUrl = url.toString();
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("clipboard_unavailable");
      }
      await navigator.clipboard.writeText(shareUrl);
      setCopiedState("copied");
    } catch {
      setCopiedState("error");
    }
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = setTimeout(() => {
      setCopiedState("idle");
    }, 1500);
  };

  return (
    <>
      {open ? (
        <div
          aria-hidden="true"
          onClick={onClose}
          className="fixed inset-0 z-40 bg-surface/80 backdrop-blur-sm lg:hidden"
        />
      ) : null}

      <aside
        aria-label="Job detail inspector"
        aria-hidden={!open}
        className={`fixed inset-y-0 right-0 z-50 flex w-full max-w-md flex-col border-l border-hairline bg-surface-1 transition-transform duration-200 lg:sticky lg:top-[var(--header-h,49px)] lg:z-0 lg:grid lg:h-[calc(100vh-var(--header-h,49px))] lg:w-auto lg:max-w-none lg:translate-x-0 lg:grid-rows-[auto_minmax(0,1fr)] lg:overflow-hidden lg:rounded-lg lg:border ${
          open ? "translate-x-0 visible" : "translate-x-full invisible lg:visible"
        }`}
      >
        <div className="flex items-center justify-between gap-2 border-b border-hairline px-3 py-2">
          <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted">
            Inspector
          </span>
          {open || job ? (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close inspector"
              className="flex h-6 items-center rounded border border-hairline bg-surface-1 px-2 font-mono text-[10px] text-muted hover:text-heading"
            >
              Esc
            </button>
          ) : null}
        </div>

        {!job ? (
          <div className="flex flex-col items-start gap-1 px-4 py-6">
            <p className="text-sm font-medium text-heading">
              Select a job to inspect.
            </p>
            <p className="text-xs text-muted">
              Use <kbd className="font-mono text-body">j</kbd>/
              <kbd className="font-mono text-body">k</kbd> then{" "}
              <kbd className="font-mono text-body">↵</kbd>.
            </p>
          </div>
        ) : (
          <div className="min-h-0 overflow-y-auto px-4 py-3">
            <div className="flex flex-wrap items-center gap-1 font-mono text-[10px] uppercase tracking-wide">
              <span className="rounded border border-hairline bg-surface-2 px-1.5 py-0.5 text-remote">
                {job.workMode}
              </span>
              <span className="rounded border border-hairline bg-surface-2 px-1.5 py-0.5 text-muted">
                {job.region}
              </span>
              {job.experienceLevel !== "unspecified" ? (
                <span className="rounded border border-hairline bg-surface-2 px-1.5 py-0.5 text-body">
                  {formatExperienceLabel(job.experienceLevel)}
                </span>
              ) : null}
              <span
                className={`rounded border border-hairline px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide ${
                  job.source === "yc" || job.source === "hn"
                    ? "border-accent bg-accent-soft text-accent"
                    : "border-hairline bg-surface-2 text-muted"
                }`}
              >
                {job.source.toUpperCase()}
              </span>
              {saved ? (
                <span className="rounded border border-accent bg-accent-soft px-1.5 py-0.5 text-accent">
                  saved
                </span>
              ) : null}
              {hidden ? (
                <span className="rounded border border-hairline bg-surface-2 px-1.5 py-0.5 text-warn">
                  hidden
                </span>
              ) : null}
              {application ? (
                <span className="rounded border border-hairline bg-surface-2 px-1.5 py-0.5 text-body">
                  {application.stage}
                </span>
              ) : null}
            </div>

            <h2 className="mt-2 text-lg font-semibold leading-snug text-heading">
              {job.title}
            </h2>
            <p className="mt-1 text-sm text-body">
              <span className="font-medium text-heading">{job.company}</span>
              <span aria-hidden="true" className="mx-1.5 text-muted">
                ·
              </span>
              <span>{job.location}</span>
            </p>

            <dl className="mt-3 grid grid-cols-2 gap-2 rounded-md border border-hairline bg-surface p-2 font-mono text-[11px]">
              <div>
                <dt className="text-[10px] uppercase tracking-wide text-muted">
                  Posted
                </dt>
                <dd
                  className="tabular-nums text-body"
                  suppressHydrationWarning
                >
                  {formatRelativeTime(job.postedAt)}
                  <span className="ml-1 text-muted">
                    ({formatUtcDate(job.postedAt)})
                  </span>
                </dd>
              </div>
              <div>
                <dt className="text-[10px] uppercase tracking-wide text-muted">
                  Salary
                </dt>
                <dd className="tabular-nums text-body">
                  {salaryStatus === "unpaid"
                    ? "Unpaid"
                    : (formatSalary(job) ?? "Not listed")}
                </dd>
              </div>
            </dl>

            {qualityFlags.length > 0 ? (
              <div className="mt-2 flex flex-wrap items-center gap-1 rounded-md border border-warn bg-surface-2 px-2 py-1 font-mono text-[10px] uppercase tracking-wide text-warn">
                <span>Quality warning</span>
                {qualityFlags.map((flag) => (
                  <span
                    key={flag}
                    className="rounded border border-warn px-1 py-0.5"
                  >
                    {flag}
                  </span>
                ))}
              </div>
            ) : null}

            {intelligence && intelligence.qualitySignals.length > 0 ? (
              <p className="mt-1 font-mono text-[10px] text-muted">
                Signals: {intelligence.qualitySignals.join(" · ")}
              </p>
            ) : null}

            {(() => {
              const geoLabel = geoScopePillLabel(intelligence?.geoScope ?? null);
              const details: string[] = [];
              if (geoLabel) {
                details.push(geoLabel);
              }
              if (intelligence?.functionalArea) {
                details.push(intelligence.functionalArea);
              }
              if (intelligence && intelligence.eligibleCountries.length > 0) {
                details.push(`Countries: ${intelligence.eligibleCountries.join(", ")}`);
              }
              if (details.length === 0) {
                return null;
              }
              return (
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  {details.map((detail, index) => (
                    <span
                      key={detail}
                      className={
                        index === 0
                          ? "rounded border border-hairline bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] text-body"
                          : "rounded border border-hairline bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] text-muted"
                      }
                    >
                      {detail}
                    </span>
                  ))}
                </div>
              );
            })()}

            <div className="mt-3 flex flex-wrap items-center gap-2">
              {safeApplyUrl ? (
                <a
                  href={safeApplyUrl}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-accent bg-accent-soft px-3 text-sm font-medium text-accent hover:bg-accent hover:text-accent-fg"
                >
                  <span>Apply on {sourceLabel} ↗</span>
                  <kbd className="rounded border border-hairline bg-surface-1 px-1 font-mono text-[10px] text-body">
                    o
                  </kbd>
                </a>
              ) : (
                <span
                  aria-disabled="true"
                  className="inline-flex h-8 items-center rounded-md border border-hairline bg-surface-2 px-3 text-sm text-muted opacity-60"
                >
                  Apply link unavailable
                </span>
              )}
              <button
                type="button"
                onClick={() => onToggleSave(job.id)}
                aria-pressed={saved}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-hairline bg-surface-1 px-2.5 font-mono text-[11px] text-heading hover:bg-surface-hover"
              >
                <span>{saved ? "Unsave" : "Save"}</span>
                <kbd className="rounded border border-hairline bg-surface-2 px-1 text-[10px] text-muted">
                  s
                </kbd>
              </button>
              <button
                type="button"
                onClick={() => onToggleHide(job.id)}
                aria-pressed={hidden}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-hairline bg-surface-1 px-2.5 font-mono text-[11px] text-heading hover:bg-surface-hover"
              >
                <span>{hidden ? "Unhide" : "Hide"}</span>
                <kbd className="rounded border border-hairline bg-surface-2 px-1 text-[10px] text-muted">
                  h
                </kbd>
              </button>
              <button
                type="button"
                onClick={() => void copyJobLink()}
                className="inline-flex h-8 items-center rounded-md border border-hairline bg-surface-1 px-2.5 font-mono text-[11px] text-heading hover:bg-surface-hover"
              >
                {copiedState === "copied"
                  ? "Copied"
                  : copiedState === "error"
                    ? "Copy failed"
                    : "Copy link"}
              </button>
            </div>

            {matchScore ? (
              <section className="mt-4 rounded-md border border-hairline bg-surface p-3">
                <h3 className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted">
                  Match
                </h3>
                <div className="mt-2 grid grid-cols-2 gap-1.5 font-mono text-[11px] sm:grid-cols-5">
                  <div className="rounded border border-hairline bg-surface-2 px-2 py-1">
                    <div className="text-[9px] uppercase text-muted">
                      Overall Match
                    </div>
                    <div className="tabular-nums text-heading">
                      {matchScore.overallMatch}%
                    </div>
                  </div>
                  <div className="rounded border border-hairline bg-surface-2 px-2 py-1">
                    <div className="text-[9px] uppercase text-muted">
                      Skills Match
                    </div>
                    <div className="tabular-nums text-body">
                      {matchScore.skillsMatch}%
                    </div>
                  </div>
                  <div className="rounded border border-hairline bg-surface-2 px-2 py-1">
                    <div className="text-[9px] uppercase text-muted">
                      Experience Match
                    </div>
                    <div className="tabular-nums text-body">
                      {matchScore.experienceMatch}%
                    </div>
                  </div>
                  <div className="rounded border border-hairline bg-surface-2 px-2 py-1">
                    <div className="text-[9px] uppercase text-muted">
                      Location Match
                    </div>
                    <div className="tabular-nums text-body">
                      {matchScore.locationMatch}%
                    </div>
                  </div>
                  <div className="rounded border border-hairline bg-surface-2 px-2 py-1">
                    <div className="text-[9px] uppercase text-muted">
                      Eligibility
                    </div>
                    <div
                      className={`uppercase ${
                        matchScore.eligibilityStatus === "eligible"
                          ? "text-fresh"
                          : matchScore.eligibilityStatus === "stretch" ||
                              (matchScore.eligibilityStatus as string) ===
                                "uncertain"
                            ? "text-warn"
                            : "text-danger"
                      }`}
                    >
                      {(matchScore.eligibilityStatus as string) ===
                      "uncertain"
                        ? "needs verification"
                        : matchScore.eligibilityStatus}
                    </div>
                  </div>
                </div>

                <div className="mt-2 space-y-2 font-mono text-[11px]">
                  {matchScore.eligibilityReason ? (
                    <div className="rounded border border-hairline bg-surface-2 px-2 py-1 text-[10px] text-muted">
                      Geo ({matchScore.geoEligibility}): {matchScore.eligibilityReason}
                    </div>
                  ) : null}
                  {matchScore.scoreBreakdown ? (
                    <div className="rounded border border-hairline bg-surface-2 px-2 py-1 text-[10px] tabular-nums text-muted">
                      Role {matchScore.scoreBreakdown.role.points}/{matchScore.scoreBreakdown.role.maxPoints}
                      {" · "}Skills {matchScore.scoreBreakdown.skills.points}/{matchScore.scoreBreakdown.skills.maxPoints}
                      {" · "}Exp {matchScore.scoreBreakdown.experience.points}/{matchScore.scoreBreakdown.experience.maxPoints}
                      {" · "}Geo {matchScore.scoreBreakdown.location.points}/{matchScore.scoreBreakdown.location.maxPoints}
                      {" · "}Mode {matchScore.scoreBreakdown.workMode.points}/{matchScore.scoreBreakdown.workMode.maxPoints}
                      {" · "}Fresh {matchScore.scoreBreakdown.freshness.points}/{matchScore.scoreBreakdown.freshness.maxPoints}
                    </div>
                  ) : null}
                  {matchScore.matchedSkills.length > 0 ? (
                    <div>
                      <div className="text-[10px] uppercase tracking-wide text-muted">
                        Matched Skills
                      </div>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {matchScore.matchedSkills.map((skill) => (
                          <span
                            key={skill}
                            className="rounded border border-hairline bg-surface-2 px-1.5 py-0.5 text-body"
                          >
                            {skill}
                          </span>
                        ))}
                      </div>
                    </div>
                  ) : null}
                  {matchScore.learningAlignedSkills && matchScore.learningAlignedSkills.length > 0 ? (
                    <div>
                      <div className="text-[10px] uppercase tracking-wide text-muted">
                        Learning Goal Alignment
                      </div>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {matchScore.learningAlignedSkills.map((skill) => (
                          <span
                            key={skill}
                            className="rounded border border-accent bg-accent-soft px-1.5 py-0.5 text-accent"
                          >
                            {skill}
                          </span>
                        ))}
                      </div>
                    </div>
                  ) : null}
                  {matchScore.missingRequiredSkills.length > 0 ? (
                    <div>
                      <div className="text-[10px] uppercase tracking-wide text-muted">
                        Missing Required Skills
                      </div>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {matchScore.missingRequiredSkills.map((skill) => (
                          <span
                            key={skill}
                            className="rounded border border-danger bg-surface-2 px-1.5 py-0.5 text-danger"
                          >
                            {skill}
                          </span>
                        ))}
                      </div>
                    </div>
                  ) : null}
                  {matchScore.missingOptionalSkills.length > 0 ? (
                    <div>
                      <div className="text-[10px] uppercase tracking-wide text-muted">
                        Missing Optional Skills
                      </div>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {matchScore.missingOptionalSkills.map((skill) => (
                          <span
                            key={skill}
                            className="rounded border border-hairline bg-surface-2 px-1.5 py-0.5 text-muted"
                          >
                            {skill}
                          </span>
                        ))}
                      </div>
                    </div>
                  ) : null}
                  {matchScore.learnableMissingSkills.length > 0 ? (
                    <div>
                      <div className="text-[10px] uppercase tracking-wide text-muted">
                        Learnable Skills
                      </div>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {matchScore.learnableMissingSkills.map((skill) => (
                          <span
                            key={skill}
                            className="rounded border border-accent bg-accent-soft px-1.5 py-0.5 text-accent"
                          >
                            {skill}
                          </span>
                        ))}
                      </div>
                    </div>
                  ) : null}
                  {matchScore.reasons.length > 0 ? (
                    <div>
                      <div className="text-[10px] uppercase tracking-wide text-muted">
                        Match Explanation
                      </div>
                      <ul className="mt-1 list-disc space-y-0.5 pl-4 text-body">
                        {matchScore.reasons.map((reason) => (
                          <li key={reason}>{reason}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </div>
              </section>
            ) : null}

            {signedIn ? (
              <section className="mt-4 rounded-md border border-hairline bg-surface p-3">
                <h3 className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted">
                  Pipeline
                </h3>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-1 text-[11px] text-muted">
                    <span className="font-mono text-[10px] uppercase tracking-wide">
                      Stage
                    </span>
                    <select
                      aria-label="Application stage"
                      value={application?.stage ?? ""}
                      onChange={(event) => {
                        const value = event.target.value;
                        if (value) {
                          void submitPipeline(
                            { stage: value as PipelineStage },
                            setSavingStage,
                          );
                        }
                      }}
                      disabled={savingStage}
                      className="h-7 rounded-md border border-hairline bg-surface-2 px-2 font-mono text-[11px] text-heading outline-none focus:border-accent"
                    >
                      <option value="">Not tracked</option>
                      {PIPELINE_STAGE_OPTIONS.map((stage) => (
                        <option key={stage.value} value={stage.value}>
                          {stage.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    disabled={savingStage}
                    onClick={() =>
                      void submitPipeline({ stage: "applied" }, setSavingStage)
                    }
                    className="h-7 rounded-md border border-accent bg-accent-soft px-2.5 font-mono text-[11px] text-accent hover:bg-accent hover:text-accent-fg disabled:opacity-60"
                  >
                    Mark Applied
                  </button>
                </div>

                <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <label className="block space-y-1">
                    <span className="font-mono text-[10px] uppercase tracking-wide text-muted">
                      Recruiter
                    </span>
                    <input
                      type="text"
                      aria-label="Recruiter name"
                      value={recruiterName}
                      onChange={(event) => setRecruiterName(event.target.value)}
                      placeholder="Recruiter name"
                      className="h-7 w-full rounded-md border border-hairline bg-surface-2 px-2 text-xs text-heading outline-none placeholder:text-muted focus:border-accent"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="font-mono text-[10px] uppercase tracking-wide text-muted">
                      Recruiter contact
                    </span>
                    <input
                      type="text"
                      aria-label="Recruiter contact"
                      value={recruiterContact}
                      onChange={(event) =>
                        setRecruiterContact(event.target.value)
                      }
                      placeholder="Email or handle"
                      className="h-7 w-full rounded-md border border-hairline bg-surface-2 px-2 text-xs text-heading outline-none placeholder:text-muted focus:border-accent"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="font-mono text-[10px] uppercase tracking-wide text-muted">
                      Follow-up
                    </span>
                    <input
                      type="date"
                      aria-label="Follow-up date"
                      value={followUpAt}
                      onChange={(event) => setFollowUpAt(event.target.value)}
                      className="h-7 w-full rounded-md border border-hairline bg-surface-2 px-2 text-xs text-heading outline-none placeholder:text-muted focus:border-accent"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="font-mono text-[10px] uppercase tracking-wide text-muted">
                      Rejection reason
                    </span>
                    <input
                      type="text"
                      aria-label="Rejection reason"
                      value={rejectionReason}
                      onChange={(event) =>
                        setRejectionReason(event.target.value)
                      }
                      placeholder="Optional"
                      className="h-7 w-full rounded-md border border-hairline bg-surface-2 px-2 text-xs text-heading outline-none placeholder:text-muted focus:border-accent"
                    />
                  </label>
                </div>
                <label className="mt-2 block space-y-1">
                  <span className="font-mono text-[10px] uppercase tracking-wide text-muted">
                    Notes
                  </span>
                  <textarea
                    aria-label="Application notes"
                    value={notes}
                    onChange={(event) => setNotes(event.target.value)}
                    rows={2}
                    placeholder="Interview prep, contacts, next steps…"
                    className="w-full rounded-md border border-hairline bg-surface-2 px-2 py-1.5 text-xs text-heading outline-none placeholder:text-muted focus:border-accent"
                  />
                </label>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={savingDetails}
                    onClick={() =>
                      void submitPipeline(
                        {
                          recruiterName,
                          recruiterContact,
                          followUpAt: followUpAt.trim() || null,
                          notes,
                          rejectionReason,
                        },
                        setSavingDetails,
                      )
                    }
                    className="h-7 rounded-md border border-hairline bg-surface-2 px-2.5 font-mono text-[11px] text-heading hover:bg-surface-hover disabled:opacity-60"
                  >
                    Save pipeline details
                  </button>
                  {pipelineStatus ? (
                    <span className="font-mono text-[10px] text-fresh">
                      {pipelineStatus}
                    </span>
                  ) : null}
                  {pipelineError ? (
                    <span className="font-mono text-[10px] text-danger">
                      {pipelineError}
                    </span>
                  ) : null}
                </div>
              </section>
            ) : null}

            {signedIn ? (
              <section className="mt-4 rounded-md border border-hairline bg-surface p-3">
                <h3 className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted">
                  Feedback
                </h3>
                <div className="mt-2 flex flex-wrap gap-1">
                  {FEEDBACK_OPTIONS.map((option) => {
                    const active = feedbackSignal === option.signal;
                    return (
                      <button
                        key={option.signal}
                        type="button"
                        disabled={savingFeedback}
                        aria-pressed={active}
                        onClick={() => void submitFeedback(option.signal)}
                        className={`inline-flex h-7 items-center rounded-md border px-2 font-mono text-[11px] transition-colors ${
                          active
                            ? "border-accent bg-accent-soft text-accent"
                            : "border-hairline bg-surface-2 text-body hover:bg-surface-hover hover:text-heading"
                        }`}
                      >
                        {option.label}
                      </button>
                    );
                  })}
                </div>
                {feedbackStatus ? (
                  <p className="mt-1 font-mono text-[10px] text-fresh">
                    {feedbackStatus}
                  </p>
                ) : null}
                {feedbackError ? (
                  <p className="mt-1 font-mono text-[10px] text-danger">
                    {feedbackError}
                  </p>
                ) : null}
              </section>
            ) : null}

            {signedIn ? (
              <section className="mt-4 rounded-md border border-hairline bg-surface p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted">
                    Resume fit
                  </h3>
                  <button
                    type="button"
                    disabled={resumeLoading}
                    onClick={() => void analyzeResumeFit()}
                    className="h-7 rounded-md border border-accent bg-accent-soft px-2.5 font-mono text-[11px] text-accent hover:bg-accent hover:text-accent-fg disabled:opacity-60"
                  >
                    {resumeLoading ? "Analyzing…" : "Analyze Resume Fit"}
                  </button>
                </div>
                {resumeError ? (
                  <p className="mt-2 font-mono text-[10px] text-danger">
                    {resumeError}
                  </p>
                ) : null}
                {resumeAnalysis ? (
                  <div className="mt-2 space-y-2 font-mono text-[11px]">
                    <p className="tabular-nums text-heading">
                      Resume match: {resumeAnalysis.matchPercent}%
                    </p>
                    <div>
                      <div className="text-[10px] uppercase tracking-wide text-muted">
                        Matched requirements
                      </div>
                      {resumeAnalysis.satisfiedRequirements.length > 0 ? (
                        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-body">
                          {resumeAnalysis.satisfiedRequirements.map((item) => (
                            <li key={item}>{item}</li>
                          ))}
                        </ul>
                      ) : (
                        <p className="mt-1 text-muted">None yet</p>
                      )}
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div>
                        <div className="text-[10px] uppercase tracking-wide text-muted">
                          Missing required skills
                        </div>
                        <div className="mt-1 flex flex-wrap gap-1">
                          {resumeAnalysis.missingRequiredSkills.length > 0 ? (
                            resumeAnalysis.missingRequiredSkills.map((skill) => (
                              <span
                                key={skill}
                                className="rounded border border-danger bg-surface-2 px-1.5 py-0.5 text-danger"
                              >
                                {skill}
                              </span>
                            ))
                          ) : (
                            <span className="text-muted">None</span>
                          )}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] uppercase tracking-wide text-muted">
                          Missing optional skills
                        </div>
                        <div className="mt-1 flex flex-wrap gap-1">
                          {resumeAnalysis.missingOptionalSkills.length > 0 ? (
                            resumeAnalysis.missingOptionalSkills.map((skill) => (
                              <span
                                key={skill}
                                className="rounded border border-hairline bg-surface-2 px-1.5 py-0.5 text-muted"
                              >
                                {skill}
                              </span>
                            ))
                          ) : (
                            <span className="text-muted">None</span>
                          )}
                        </div>
                      </div>
                    </div>
                    {resumeAnalysis.relevantProjects.length > 0 ? (
                      <div>
                        <div className="text-[10px] uppercase tracking-wide text-muted">
                          Relevant projects
                        </div>
                        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-body">
                          {resumeAnalysis.relevantProjects.map((project) => (
                            <li key={project.name}>
                              <span className="text-heading">
                                {project.name}
                              </span>
                              {project.summary ? (
                                <span className="text-muted">
                                  {" "}
                                  — {project.summary}
                                </span>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                    {resumeAnalysis.suggestions.length > 0 ? (
                      <div>
                        <div className="text-[10px] uppercase tracking-wide text-muted">
                          Resume suggestions
                        </div>
                        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-body">
                          {resumeAnalysis.suggestions.map((suggestion) => (
                            <li key={suggestion}>{suggestion}</li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                    {resumeAnalysis.interviewTopics.length > 0 ? (
                      <div>
                        <div className="text-[10px] uppercase tracking-wide text-muted">
                          Interview topics
                        </div>
                        <div className="mt-1 flex flex-wrap gap-1">
                          {resumeAnalysis.interviewTopics.map((topic) => (
                            <span
                              key={topic}
                              className="rounded border border-accent bg-accent-soft px-1.5 py-0.5 text-accent"
                            >
                              {topic}
                            </span>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </section>
            ) : null}

            <div className="mt-4 border-t border-hairline pt-3">
              <h3 className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted">
                Description
              </h3>
              {descriptionLoading ? (
                <div
                  role="status"
                  aria-label="Loading full description"
                  className="mt-2 space-y-2"
                >
                  <div className="h-3 w-11/12 animate-pulse rounded bg-surface-2" />
                  <div className="h-3 w-full animate-pulse rounded bg-surface-2" />
                  <div className="h-3 w-4/5 animate-pulse rounded bg-surface-2" />
                  <div className="h-3 w-3/4 animate-pulse rounded bg-surface-2" />
                </div>
              ) : effectiveDescription ? (
                <div
                  className="mt-2 space-y-2 text-sm leading-relaxed text-body [&_a]:text-accent [&_a]:underline [&_a]:underline-offset-2 [&_blockquote]:border-l [&_blockquote]:border-hairline-strong [&_blockquote]:pl-3 [&_blockquote]:text-muted [&_code]:rounded [&_code]:bg-surface-2 [&_code]:px-1 [&_code]:font-mono [&_h1]:text-base [&_h1]:font-semibold [&_h1]:text-heading [&_h2]:text-sm [&_h2]:font-semibold [&_h2]:text-heading [&_h3]:text-sm [&_h3]:font-semibold [&_h3]:text-heading [&_li]:mb-1 [&_ol]:list-decimal [&_ol]:pl-4 [&_p]:mb-2 [&_pre]:overflow-x-auto [&_pre]:rounded [&_pre]:bg-surface-2 [&_pre]:p-2 [&_pre]:font-mono [&_ul]:list-disc [&_ul]:pl-4"
                  dangerouslySetInnerHTML={{ __html: effectiveDescription }}
                />
              ) : (
                <div className="mt-2 space-y-1.5">
                  {descriptionError ? (
                    <p className="font-mono text-[11px] text-warn">
                      {descriptionError}
                    </p>
                  ) : null}
                  <p className="text-sm leading-relaxed text-body">
                    {job.descriptionSnippet || "No description provided."}
                  </p>
                </div>
              )}
            </div>

            {parseTags(job.tagsJson).length > 0 ? (
              <div className="mt-3 flex flex-wrap items-center gap-1">
                {parseTags(job.tagsJson).map((tag) => (
                  <span
                    key={tag}
                    className="rounded-sm bg-accent-soft px-1.5 py-0.5 font-mono text-[10px] text-accent"
                  >
                    {tag}
                  </span>
                ))}
              </div>
            ) : null}

            <div className="mt-3 border-t border-hairline pt-2 text-[11px] text-muted">
              {attributionUrl ? (
                <a
                  href={attributionUrl}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="font-mono text-muted underline underline-offset-2 hover:text-accent"
                >
                  Source: {sourceLabel} ↗
                </a>
              ) : (
                <span className="font-mono text-muted">
                  Source: {sourceLabel}
                </span>
              )}
            </div>
          </div>
        )}
      </aside>
    </>
  );
}

function parseTags(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .filter((tag): tag is string => typeof tag === "string")
      .slice(0, 12);
  } catch {
    return [];
  }
}
