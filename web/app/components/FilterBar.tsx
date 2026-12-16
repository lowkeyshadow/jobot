import {
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { Form, Link } from "react-router";
import {
  EXP_FILTERS,
  FRESHNESS_DAYS,
  REGIONS,
  ROLE_CATEGORIES,
  WORK_MODES,
  type SortOrder,
} from "../lib/validation";
import type { RadarFilters } from "../lib/radars";

interface FilterBarProps {
  filters: RadarFilters;
  showReset: boolean;
  searchInputRef: RefObject<HTMLInputElement | null>;
  sort: SortOrder;
  signedIn: boolean;
  hasInterests: boolean;
  useInterests: boolean;
  interestSummary: string | null;
}

const QUICK_TAGS = [
  "typescript",
  "react",
  "rust",
  "python",
  "go",
  "kubernetes",
  "aws",
  "node.js",
] as const;

const MODE_LABELS: Record<string, string> = {
  remote: "Remote",
  hybrid: "Hybrid",
  onsite: "Onsite",
  unknown: "Unknown",
};

const ROLE_LABELS: Record<string, string> = {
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
  beginner: "Fresher / 0-1 yrs & Intern",
  internship: "Internship",
  entry: "0-1 yrs / Entry",
  junior_mid: "1-3 yrs",
  mid: "3-5 yrs",
  senior: "5+ yrs / Senior",
  unspecified: "Unspecified",
};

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
}: FilterBarProps) {
  const formRef = useRef<HTMLFormElement>(null);
  const tagsInputRef = useRef<HTMLInputElement>(null);
  const [selectedTags, setSelectedTags] = useState<string[]>(filters.tags);

  const tagsKey = filters.tags.join(",");
  const signature = [
    filters.q,
    filters.mode,
    filters.role,
    filters.region,
    filters.exp,
    tagsKey,
    filters.days ?? "",
    filters.salaryOnly ? "1" : "0",
    sort,
    useInterests ? "1" : "0",
  ].join("|");

  useEffect(() => {
    setSelectedTags(filters.tags);
    if (tagsInputRef.current) {
      tagsInputRef.current.value = filters.tags.join(",");
    }
  }, [filters.tags, tagsKey]);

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

  return (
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
            placeholder="Search title, company, tags, description…"
            autoComplete="off"
            className="h-8 w-full rounded-md border border-hairline bg-surface-1 pl-2.5 pr-16 text-sm text-heading outline-none placeholder:text-muted focus:border-accent"
          />
          <span className="pointer-events-none absolute inset-y-0 right-2 flex items-center gap-1 font-mono text-[10px] text-muted">
            <kbd className="rounded border border-hairline bg-surface-2 px-1">
              /
            </kbd>
            <kbd className="rounded border border-hairline bg-surface-2 px-1">
              ⌘K
            </kbd>
          </span>
        </div>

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
              defaultChecked={filters.mode === ""}
              onChange={submit}
              className="peer sr-only"
            />
            <span className={`${pillClass} ${pillIdle} peer-checked:border-accent peer-checked:bg-accent-soft peer-checked:text-accent`}>
              Any
            </span>
          </label>
          {WORK_MODES.map((mode) => (
            <label key={mode} className="cursor-pointer">
              <input
                type="radio"
                name="mode"
                value={mode}
                defaultChecked={filters.mode === mode}
                onChange={submit}
                className="peer sr-only"
              />
              <span
                className={`${pillClass} ${pillIdle} peer-checked:border-accent peer-checked:bg-accent-soft peer-checked:text-accent`}
              >
                {MODE_LABELS[mode] ?? mode}
              </span>
            </label>
          ))}
        </div>

        <label className="flex items-center gap-1">
          <span className="font-mono text-[10px] uppercase tracking-wide text-muted">
            Role
          </span>
          <select
            name="role"
            defaultValue={filters.role}
            onChange={submit}
            className={fieldClass}
          >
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
            defaultValue={filters.region}
            onChange={submit}
            className={fieldClass}
          >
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
            defaultValue={filters.exp}
            onChange={submit}
            className={fieldClass}
          >
            <option value="">Any experience</option>
            {EXP_FILTERS.map((exp) => (
              <option key={exp} value={exp}>
                {EXPERIENCE_LABELS[exp] ?? exp}
              </option>
            ))}
          </select>
        </label>
      </div>

      {useInterests && interestSummary ? (
        <div className="flex w-full flex-wrap items-center gap-2 border border-hairline bg-surface-1 px-2 py-1.5 font-mono text-[11px] text-muted">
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
            { value: "newest", label: "Newest" },
          ].map(({ value, label }) => (
            <label key={value} className="cursor-pointer">
              <input
                type="radio"
                name="sort"
                value={value}
                defaultChecked={sort === value}
                onChange={submit}
                className="peer sr-only"
              />
              <span
                className={`${pillClass} ${pillIdle} peer-checked:border-accent peer-checked:bg-accent-soft peer-checked:text-accent`}
              >
                {label}
              </span>
            </label>
          ))}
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
        </div>

        <input
          ref={tagsInputRef}
          type="hidden"
          name="tags"
          defaultValue={filters.tags.join(",")}
        />

        <div className="ml-auto flex items-center gap-2">
          {showReset ? <ResetFiltersButton /> : null}
          <button
            type="submit"
            className="h-7 rounded-md border border-hairline bg-surface-2 px-2.5 font-mono text-[11px] text-heading hover:bg-surface-hover"
          >
            Apply
          </button>
        </div>
      </div>
    </Form>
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
