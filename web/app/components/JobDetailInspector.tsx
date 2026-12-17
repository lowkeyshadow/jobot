import { useEffect, useMemo, useState } from "react";
import type { JobRow } from "../db/schema";
import {
  formatExperienceLabel,
  formatRelativeTime,
  formatSalary,
  formatUtcDate,
  sanitizeHtml,
} from "../lib/format";

interface JobDetailInspectorProps {
  job: JobRow | null;
  open: boolean;
  saved: boolean;
  hidden: boolean;
  onClose: () => void;
  onToggleSave: (id: string) => void;
  onToggleHide: (id: string) => void;
}

const descriptionCache = new Map<string, string>();

export function JobDetailInspector({
  job,
  open,
  saved,
  hidden,
  onClose,
  onToggleSave,
  onToggleHide,
}: JobDetailInspectorProps) {
  const safeDescription = useMemo(
    () => (job ? sanitizeHtml(job.descriptionHtml) : ""),
    [job],
  );

  const [r2Description, setR2Description] = useState<string | null>(null);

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
      return;
    }
    let cancelled = false;
    const cached = descriptionCache.get(descriptionFetchId);
    if (cached !== undefined) {
      setR2Description(cached);
      return;
    }
    setR2Description(null);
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
      })
      .catch(() => {
        if (!cancelled) {
          setR2Description(null);
        }
      })
    return () => {
      cancelled = true;
    };
  }, [descriptionFetchId]);

  const attributionUrl = job
    ? job.sourceUrl || job.applyUrl
    : undefined;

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
        className={`fixed inset-y-0 right-0 z-50 flex w-full max-w-md flex-col border-l border-hairline bg-surface-1 transition-transform duration-200 lg:sticky lg:top-[49px] lg:z-0 lg:grid lg:h-[calc(100vh-49px)] lg:w-auto lg:max-w-none lg:translate-x-0 lg:grid-rows-[auto_minmax(0,1fr)] lg:overflow-hidden lg:rounded-lg lg:border ${
          open ? "translate-x-0" : "translate-x-full"
        }`}
      >
        <div className="flex items-center justify-between gap-2 border-b border-hairline px-3 py-2">
          <span className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted">
            Inspector
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close inspector"
            className="flex h-6 items-center rounded border border-hairline bg-surface-1 px-2 font-mono text-[10px] text-muted hover:text-heading lg:hidden"
          >
            Esc
          </button>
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
                  {formatSalary(job) ?? "Not listed"}
                </dd>
              </div>
            </dl>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <a
                href={job.applyUrl}
                target="_blank"
                rel="noreferrer noopener"
                className="inline-flex h-8 items-center rounded-md border border-accent bg-accent-soft px-3 text-sm font-medium text-accent hover:bg-accent hover:text-accent-fg"
              >
                Apply on {job.source} ↗
              </a>
              <button
                type="button"
                onClick={() => onToggleSave(job.id)}
                aria-pressed={saved}
                className="inline-flex h-8 items-center rounded-md border border-hairline bg-surface-1 px-2.5 font-mono text-[11px] text-heading hover:bg-surface-hover"
              >
                {saved ? "Unsave" : "Save"}
              </button>
              <button
                type="button"
                onClick={() => onToggleHide(job.id)}
                aria-pressed={hidden}
                className="inline-flex h-8 items-center rounded-md border border-hairline bg-surface-1 px-2.5 font-mono text-[11px] text-heading hover:bg-surface-hover"
              >
                {hidden ? "Unhide" : "Hide"}
              </button>
            </div>

            <div className="mt-4 border-t border-hairline pt-3">
              <h3 className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted">
                Description
              </h3>
              {effectiveDescription ? (
                <div
                  className="mt-2 space-y-2 text-sm leading-relaxed text-body [&_a]:text-accent [&_a]:underline [&_a]:underline-offset-2 [&_blockquote]:border-l [&_blockquote]:border-hairline-strong [&_blockquote]:pl-3 [&_blockquote]:text-muted [&_code]:rounded [&_code]:bg-surface-2 [&_code]:px-1 [&_code]:font-mono [&_h1]:text-base [&_h1]:font-semibold [&_h1]:text-heading [&_h2]:text-sm [&_h2]:font-semibold [&_h2]:text-heading [&_h3]:text-sm [&_h3]:font-semibold [&_h3]:text-heading [&_li]:mb-1 [&_ol]:list-decimal [&_ol]:pl-4 [&_p]:mb-2 [&_pre]:overflow-x-auto [&_pre]:rounded [&_pre]:bg-surface-2 [&_pre]:p-2 [&_pre]:font-mono [&_ul]:list-disc [&_ul]:pl-4"
                  dangerouslySetInnerHTML={{ __html: effectiveDescription }}
                />
              ) : (
                <p className="mt-2 text-sm leading-relaxed text-body">
                  {job.descriptionSnippet || "No description provided."}
                </p>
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
              <a
                href={attributionUrl}
                target="_blank"
                rel="noreferrer noopener"
                className="font-mono text-muted underline underline-offset-2 hover:text-accent"
              >
                Source attribution: {job.source} ↗
              </a>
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
