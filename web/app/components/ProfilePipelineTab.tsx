import { useEffect, useState } from "react";
import { Link } from "react-router";
import { safeHttpUrl } from "../lib/format";
import type {
  JobApplicationRecord,
  PipelineCounts,
  PipelineStage,
} from "../lib/pipeline";
import { PIPELINE_STAGES } from "../lib/profileShared";

const STAGE_LABELS: Record<PipelineStage, string> = {
  discovered: "Discovered",
  shortlisted: "Shortlisted",
  applied: "Applied",
  assessment: "Assessment",
  interviewing: "Interviewing",
  rejected: "Rejected",
  offer: "Offers",
};

const fieldClass =
  "h-8 rounded-md border border-hairline bg-surface px-2 text-xs text-heading outline-none focus:border-accent";
const textareaClass =
  "rounded-md border border-hairline bg-surface px-2 py-1 text-xs text-heading outline-none focus:border-accent";
const buttonClass =
  "inline-flex h-7 items-center rounded-md border border-hairline bg-surface-2 px-2.5 font-mono text-[11px] text-heading hover:bg-surface-hover";
const accentButtonClass =
  "inline-flex h-7 items-center rounded-md border border-accent bg-accent-soft px-2.5 font-mono text-[11px] text-accent hover:bg-accent hover:text-accent-fg";
const dangerButtonClass =
  "inline-flex h-7 items-center rounded-md border border-danger px-2.5 font-mono text-[11px] font-medium text-danger hover:bg-surface-hover";
const labelClass =
  "flex flex-col gap-1 font-mono text-[10px] uppercase tracking-wide text-muted";

interface StatusNotice {
  message: string;
  isError?: boolean;
}

function snapshotText(
  application: JobApplicationRecord,
  key: string,
): string {
  const value = application.jobSnapshot[key];
  return typeof value === "string" ? value : "";
}

function toDateInput(value: string | null): string {
  return value ? value.slice(0, 10) : "";
}

function fromDateInput(value: string): string | null {
  return value ? `${value}T00:00:00.000Z` : null;
}

export function ProfilePipelineTab({
  applications: initialApplications,
  pipelineCounts: initialCounts,
}: {
  applications: JobApplicationRecord[];
  pipelineCounts: PipelineCounts;
}) {
  const [applications, setApplications] =
    useState<JobApplicationRecord[]>(initialApplications);
  const [counts, setCounts] = useState<PipelineCounts>(initialCounts);
  const [stageFilter, setStageFilter] = useState<PipelineStage | "all">("all");
  const [status, setStatus] = useState<StatusNotice | null>(null);

  useEffect(() => {
    setApplications(initialApplications);
  }, [initialApplications]);

  useEffect(() => {
    setCounts(initialCounts);
  }, [initialCounts]);

  const visible =
    stageFilter === "all"
      ? applications
      : applications.filter((entry) => entry.stage === stageFilter);

  const handleSaved = (saved: JobApplicationRecord, nextCounts?: PipelineCounts) => {
    setApplications((current) =>
      current.map((entry) => (entry.jobId === saved.jobId ? saved : entry)),
    );
    if (nextCounts) {
      setCounts(nextCounts);
    }
    setStatus({ message: "Application saved." });
  };

  const handleRemoved = (jobId: string) => {
    setApplications((current) =>
      current.filter((entry) => entry.jobId !== jobId),
    );
    setCounts((current) => {
      const removed = applications.find((entry) => entry.jobId === jobId);
      if (!removed) {
        return current;
      }
      return {
        ...current,
        [removed.stage]: Math.max(0, current[removed.stage] - 1),
      };
    });
    setStatus({ message: "Application removed." });
  };

  return (
    <section className="rounded-lg border border-hairline bg-surface-1">
      <div className="border-b border-hairline px-3 py-2">
        <h2 className="text-sm font-semibold text-heading">
          Application Tracker
        </h2>
        <p className="mt-0.5 text-xs text-body">
          Track roles you shortlist. Jobot never submits an application for
          you — saving here only updates your own tracker.
        </p>
      </div>

      <div className="border-b border-hairline px-3 py-3">
        <div className="flex flex-wrap gap-1.5" aria-label="Pipeline funnel">
          {PIPELINE_STAGES.map((stage) => (
            <span
              key={stage}
              className="rounded-md border border-hairline bg-surface px-2 py-1 font-mono text-[11px] text-body"
            >
              {STAGE_LABELS[stage]}{" "}
              <span className="tabular-nums text-accent">{counts[stage]}</span>
            </span>
          ))}
        </div>

        <div
          className="mt-2 flex flex-wrap gap-1"
          role="tablist"
          aria-label="Pipeline stage filter"
        >
          <button
            type="button"
            role="tab"
            aria-selected={stageFilter === "all"}
            onClick={() => setStageFilter("all")}
            className={`inline-flex h-6 items-center rounded border px-2 font-mono text-[11px] ${
              stageFilter === "all"
                ? "border-accent bg-accent-soft text-accent"
                : "border-hairline bg-surface-2 text-heading hover:bg-surface-hover"
            }`}
          >
            All
          </button>
          {PIPELINE_STAGES.map((stage) => (
            <button
              key={stage}
              type="button"
              role="tab"
              aria-selected={stageFilter === stage}
              onClick={() => setStageFilter(stage)}
              className={`inline-flex h-6 items-center rounded border px-2 font-mono text-[11px] ${
                stageFilter === stage
                  ? "border-accent bg-accent-soft text-accent"
                  : "border-hairline bg-surface-2 text-heading hover:bg-surface-hover"
              }`}
            >
              {STAGE_LABELS[stage]}
            </button>
          ))}
        </div>

        {status ? (
          <p
            className={`mt-2 font-mono text-[11px] ${
              status.isError ? "text-danger" : "text-accent"
            }`}
            role="status"
            aria-live="polite"
          >
            {status.message}
          </p>
        ) : null}
      </div>

      {visible.length === 0 ? (
        <p className="px-3 py-4 text-sm text-body">
          No applications in this stage yet. Shortlist a recommended job to
          start tracking it here.
        </p>
      ) : (
        <ul className="m-0 list-none p-0">
          {visible.map((application) => (
            <ApplicationCard
              key={application.jobId}
              application={application}
              onSaved={handleSaved}
              onRemoved={handleRemoved}
              onStatus={setStatus}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function ApplicationCard({
  application,
  onSaved,
  onRemoved,
  onStatus,
}: {
  application: JobApplicationRecord;
  onSaved: (saved: JobApplicationRecord, counts?: PipelineCounts) => void;
  onRemoved: (jobId: string) => void;
  onStatus: (notice: StatusNotice) => void;
}) {
  const [stage, setStage] = useState<PipelineStage>(application.stage);
  const [appliedAt, setAppliedAt] = useState(toDateInput(application.appliedAt));
  const [followUpAt, setFollowUpAt] = useState(
    toDateInput(application.followUpAt),
  );
  const [recruiterName, setRecruiterName] = useState(application.recruiterName);
  const [recruiterContact, setRecruiterContact] = useState(
    application.recruiterContact,
  );
  const [notes, setNotes] = useState(application.notes);
  const [rejectionReason, setRejectionReason] = useState(
    application.rejectionReason,
  );
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [confirmingRemove, setConfirmingRemove] = useState(false);

  useEffect(() => {
    setStage(application.stage);
    setAppliedAt(toDateInput(application.appliedAt));
    setFollowUpAt(toDateInput(application.followUpAt));
    setRecruiterName(application.recruiterName);
    setRecruiterContact(application.recruiterContact);
    setNotes(application.notes);
    setRejectionReason(application.rejectionReason);
    setConfirmingRemove(false);
  }, [application]);

  const title = snapshotText(application, "title") || application.jobId;
  const company = snapshotText(application, "company");
  const location = snapshotText(application, "location");
  const applyHref = safeHttpUrl(
    snapshotText(application, "applyUrl") ||
      snapshotText(application, "apply_url"),
  );
  const sourceHref = safeHttpUrl(
    snapshotText(application, "sourceUrl") ||
      snapshotText(application, "source_url"),
  );

  const save = async () => {
    setSaving(true);
    try {
      const response = await fetch("/api/pipeline", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jobId: application.jobId,
          profileId: application.profileId,
          stage,
          appliedAt: fromDateInput(appliedAt),
          followUpAt: fromDateInput(followUpAt),
          recruiterName,
          recruiterContact,
          notes,
          rejectionReason,
        }),
      });
      const data = (await response.json().catch(() => null)) as {
        ok?: boolean;
        application?: JobApplicationRecord;
        counts?: PipelineCounts;
        error?: string;
      } | null;
      if (!response.ok || !data?.application) {
        onStatus({
          message: data?.error ?? "Could not save this application.",
          isError: true,
        });
        return;
      }
      onSaved(data.application, data.counts);
    } catch {
      onStatus({
        message: "Could not save this application.",
        isError: true,
      });
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    setRemoving(true);
    try {
      const response = await fetch(
        `/api/pipeline?jobId=${encodeURIComponent(application.jobId)}`,
        { method: "DELETE" },
      );
      if (!response.ok) {
        onStatus({
          message: "Could not remove this application.",
          isError: true,
        });
        return;
      }
      onRemoved(application.jobId);
    } catch {
      onStatus({
        message: "Could not remove this application.",
        isError: true,
      });
    } finally {
      setRemoving(false);
      setConfirmingRemove(false);
    }
  };

  return (
    <li className="border-b border-hairline px-3 py-3 last:border-b-0">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-sm font-semibold text-heading">{title}</span>
        <span className="rounded border border-accent bg-accent-soft px-1 py-0.5 font-mono text-[9px] uppercase tracking-wide text-accent">
          {STAGE_LABELS[stage]}
        </span>
      </div>
      <p className="mt-0.5 text-xs text-body">
        {[company, location].filter(Boolean).join(" · ")}
      </p>

      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        <label className={labelClass}>
          Stage
          <select
            value={stage}
            onChange={(event) => setStage(event.target.value as PipelineStage)}
            className={fieldClass}
          >
            {PIPELINE_STAGES.map((option) => (
              <option key={option} value={option}>
                {STAGE_LABELS[option]}
              </option>
            ))}
          </select>
        </label>
        <label className={labelClass}>
          Applied date
          <input
            type="date"
            value={appliedAt}
            onChange={(event) => setAppliedAt(event.target.value)}
            className={fieldClass}
          />
        </label>
        <label className={labelClass}>
          Follow-up reminder date
          <input
            type="date"
            value={followUpAt}
            onChange={(event) => setFollowUpAt(event.target.value)}
            className={fieldClass}
          />
        </label>
        <label className={labelClass}>
          Recruiter name
          <input
            value={recruiterName}
            onChange={(event) => setRecruiterName(event.target.value)}
            placeholder="Recruiter name"
            className={fieldClass}
          />
        </label>
        <label className={labelClass}>
          Recruiter contact
          <input
            value={recruiterContact}
            onChange={(event) => setRecruiterContact(event.target.value)}
            placeholder="Email or phone"
            className={fieldClass}
          />
        </label>
        <label className={labelClass}>
          Rejection reason
          <input
            value={rejectionReason}
            onChange={(event) => setRejectionReason(event.target.value)}
            placeholder="Rejection reason"
            className={fieldClass}
          />
        </label>
        <label className={`${labelClass} sm:col-span-2`}>
          Notes
          <textarea
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            placeholder="Notes, next steps, interview prep…"
            rows={3}
            className={textareaClass}
          />
        </label>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          disabled={saving}
          onClick={() => void save()}
          className={accentButtonClass}
        >
          {saving ? "Saving…" : "Save application"}
        </button>
        <Link
          to={`/?job=${encodeURIComponent(application.jobId)}`}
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
        {confirmingRemove ? (
          <>
            <button
              type="button"
              disabled={removing}
              onClick={() => void remove()}
              className={dangerButtonClass}
            >
              {removing ? "Removing…" : "Confirm remove"}
            </button>
            <button
              type="button"
              disabled={removing}
              onClick={() => setConfirmingRemove(false)}
              className={buttonClass}
            >
              Cancel
            </button>
          </>
        ) : (
          <button
            type="button"
            disabled={removing}
            onClick={() => setConfirmingRemove(true)}
            className={dangerButtonClass}
          >
            Remove
          </button>
        )}
        <span className="font-mono text-[10px] text-muted">
          Updates only when you save — nothing is applied automatically.
        </span>
      </div>
    </li>
  );
}
