import type { JobRow } from "../db/schema";
import { parseJobIntelligence } from "../lib/jobIntel";
import {
  formatExperienceLabel,
  formatRelativeTime,
  formatSalary,
  safeHttpUrl,
} from "../lib/format";
import type { JobMatchScore } from "../lib/matching";
import type { PipelineStage } from "../lib/pipeline";

interface JobListProps {
  jobs: JobRow[];
  selectedId: string | null;
  savedIds: ReadonlySet<string>;
  hiddenIds: ReadonlySet<string>;
  view: "all" | "saved" | "hidden";
  onSelect: (id: string) => void;
  onInspect: (id: string) => void;
  onToggleSave: (id: string) => void;
  onToggleHide: (id: string) => void;
  matchScores?: Record<string, JobMatchScore>;
  pipelineStages?: Record<string, PipelineStage>;
}

function getJobWarningFlags(job: JobRow): string[] {
  const intelligence = parseJobIntelligence(job);
  const raw = intelligence.raw;
  const flags = new Set<string>(intelligence.qualitySignals);
  const rawSalaryStatus = raw.salaryStatus ?? raw.salary_status;
  if (
    rawSalaryStatus === "unpaid" ||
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

const kbdClass =
  "mx-0.5 inline-flex min-w-[1.1rem] justify-center rounded border border-hairline bg-surface-2 px-1 text-[10px] text-body";

export function JobList({
  jobs,
  selectedId,
  savedIds,
  hiddenIds,
  view,
  onSelect,
  onInspect,
  onToggleSave,
  onToggleHide,
  matchScores,
  pipelineStages,
}: JobListProps) {
  return (
    <div className="overflow-hidden rounded-lg border border-hairline bg-surface-1">
      <ul role="listbox" aria-label="Job results" className="m-0 list-none p-0">
        {jobs.map((job, index) => {
          const selected = job.id === selectedId;
          const saved = savedIds.has(job.id);
          const hidden = hiddenIds.has(job.id);
          const salary = formatSalary(job);
          const tags = parseTags(job.tagsJson);
          const matchScore = matchScores?.[job.id];
          const pipelineStage = pipelineStages?.[job.id];
          const warnings = getJobWarningFlags(job);
          const safeApplyUrl = safeHttpUrl(job.applyUrl);

          return (
            <li key={job.id}>
              <div
                role="option"
                aria-selected={selected}
                tabIndex={0}
                data-job-id={job.id}
                onClick={() => onSelect(job.id)}
                onDoubleClick={() => onInspect(job.id)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onSelect(job.id);
                  }
                }}
                className={`grid cursor-pointer grid-cols-[1.75rem_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 border-b border-hairline px-2 py-1.5 last:border-b-0 md:grid-cols-[1.75rem_minmax(0,1fr)_6.5rem_5.25rem_4.5rem_auto] lg:grid-cols-[1.75rem_minmax(0,1fr)_8rem_13rem_5.5rem_auto] ${
                  selected ? "bg-surface-2" : "hover:bg-surface-hover"
                }`}
              >
                <span className="font-mono text-[10px] tabular-nums text-muted">
                  {String(index + 1).padStart(2, "0")}
                </span>

                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span
                      title={job.title}
                      className="truncate text-sm font-medium text-heading"
                    >
                      {job.title}
                    </span>
                    {saved ? (
                      <span className="shrink-0 font-mono text-[10px] uppercase tracking-wide text-accent">
                        saved
                      </span>
                    ) : null}
                    {hidden ? (
                      <span className="shrink-0 font-mono text-[10px] uppercase tracking-wide text-warn">
                        hidden
                      </span>
                    ) : null}
                    {matchScore ? (
                      <span
                        title={matchScore.reasons.join(" · ")}
                        className="shrink-0 rounded border border-accent bg-accent-soft px-1 font-mono text-[10px] tabular-nums text-accent"
                      >
                        {matchScore.overallMatch}%
                      </span>
                    ) : null}
                    {pipelineStage ? (
                      <span className="shrink-0 rounded border border-hairline bg-surface-2 px-1 font-mono text-[10px] uppercase tracking-wide text-body">
                        {pipelineStage}
                      </span>
                    ) : null}
                    {warnings.map((warning) => (
                      <span
                        key={warning}
                        className={`shrink-0 rounded border px-1 font-mono text-[10px] uppercase tracking-wide ${
                          warning === "unpaid"
                            ? "border-warn text-warn"
                            : "border-danger text-danger"
                        }`}
                      >
                        {warning}
                      </span>
                    ))}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted">
                    <span className="text-body">{job.company}</span>
                    <span aria-hidden="true">·</span>
                    <span
                      title={job.location}
                      className="truncate"
                    >
                      {job.location}
                    </span>
                    {tags.map((tag) => (
                      <span
                        key={tag}
                        className="rounded-sm bg-accent-soft px-1 font-mono text-[10px] text-accent"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                </div>

                <span className="hidden font-mono text-[11px] tabular-nums text-body md:block">
                  {salary ?? "—"}
                </span>

                <div className="hidden flex-wrap items-center gap-1 md:flex">
                  <span className="rounded border border-hairline bg-surface-2 px-1 py-0.5 font-mono text-[10px] uppercase tracking-wide text-remote">
                    {job.workMode}
                  </span>
                  <span className="hidden rounded border border-hairline bg-surface-2 px-1 py-0.5 font-mono text-[10px] uppercase tracking-wide text-muted lg:inline-flex">
                    {job.region}
                  </span>
                  {job.experienceLevel !== "unspecified" ? (
                    <span className="hidden rounded border border-hairline bg-surface-2 px-1 py-0.5 font-mono text-[10px] uppercase tracking-wide text-body lg:inline-flex">
                      {formatExperienceLabel(job.experienceLevel)}
                    </span>
                  ) : null}
                  <span
                    className={`hidden rounded border border-hairline px-1 py-0.5 font-mono text-[10px] uppercase tracking-wide lg:inline-flex ${
                      job.source === "yc" || job.source === "hn"
                        ? "border-accent bg-accent-soft text-accent"
                        : "border-hairline bg-surface-2 text-muted"
                    }`}
                  >
                    {job.source.toUpperCase()}
                  </span>
                </div>

                <time
                  dateTime={job.postedAt}
                  suppressHydrationWarning
                  className="hidden font-mono text-[11px] tabular-nums text-muted md:block"
                >
                  {formatRelativeTime(job.postedAt)}
                </time>

                <div className="flex items-center justify-end gap-1">
                  <button
                    type="button"
                    aria-label={saved ? "Unsave job" : "Save job"}
                    aria-pressed={saved}
                    onClick={(event) => {
                      event.stopPropagation();
                      onToggleSave(job.id);
                    }}
                    className={`flex h-9 w-9 items-center justify-center rounded border font-mono text-xs lg:h-6 lg:w-6 lg:text-[11px] ${
                      saved
                        ? "border-accent bg-accent-soft text-accent"
                        : "border-hairline bg-surface-1 text-muted hover:text-heading"
                    }`}
                  >
                    {saved ? "★" : "☆"}
                  </button>
                  <button
                    type="button"
                    aria-label={hidden ? "Unhide job" : "Hide job"}
                    aria-pressed={hidden}
                    onClick={(event) => {
                      event.stopPropagation();
                      onToggleHide(job.id);
                    }}
                    className="flex h-9 w-9 items-center justify-center rounded border border-hairline bg-surface-1 font-mono text-xs text-muted hover:text-heading lg:h-6 lg:w-6 lg:text-[11px]"
                  >
                    {view === "hidden" ? "↺" : "✕"}
                  </button>
                  {safeApplyUrl ? (
                    <a
                      href={safeApplyUrl}
                      target="_blank"
                      rel="noreferrer noopener"
                      aria-label={`Apply to ${job.title}`}
                      onClick={(event) => event.stopPropagation()}
                      className="flex h-9 w-9 items-center justify-center rounded border border-hairline bg-surface-1 font-mono text-xs text-muted hover:text-accent lg:h-6 lg:w-6 lg:text-[11px]"
                    >
                      ↗
                    </a>
                  ) : (
                    <span
                      aria-disabled="true"
                      className="flex h-9 w-9 items-center justify-center rounded border border-hairline bg-surface-1 font-mono text-xs text-muted opacity-40 lg:h-6 lg:w-6 lg:text-[11px]"
                    >
                      ↗
                    </span>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-hairline bg-surface px-2 py-1.5 font-mono text-[10px] text-muted">
        <span>
          <kbd className={kbdClass}>j</kbd>
          <kbd className={kbdClass}>k</kbd> move
        </span>
        <span>
          <kbd className={kbdClass}>s</kbd> save
        </span>
        <span>
          <kbd className={kbdClass}>h</kbd> hide
        </span>
        <span>
          <kbd className={kbdClass}>o</kbd> apply
        </span>
        <span>
          <kbd className={kbdClass}>↵</kbd> inspect
        </span>
        <span>
          <kbd className={kbdClass}>/</kbd> search
        </span>
      </div>
    </div>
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
      .slice(0, 5);
  } catch {
    return [];
  }
}
