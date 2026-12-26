import { useState } from "react";
import {
  buildDefaultCandidateProfile,
  computeProfileCompleteness,
  type CandidateExperience,
  type CandidateProfile,
  type CandidateProject,
  type CandidateSkill,
  type SkillLevel,
} from "../lib/matching";
import { parseResumeText } from "../lib/resumeAnalysis";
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

const REGION_LABELS: Record<Region, string> = {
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

const EDUCATION_LEVELS = [
  "unknown",
  "highschool",
  "diploma",
  "bachelors",
  "masters",
  "phd",
] as const;

const SKILL_LEVELS: SkillLevel[] = ["beginner", "familiar", "intermediate", "advanced"];

const fieldClass =
  "h-8 rounded-md border border-hairline bg-surface px-2 text-xs text-heading outline-none focus:border-accent";
const textareaClass =
  "rounded-md border border-hairline bg-surface px-2 py-1 text-xs text-heading outline-none focus:border-accent";
const buttonClass =
  "inline-flex h-7 items-center rounded-md border border-hairline bg-surface-2 px-2.5 font-mono text-[11px] text-heading hover:bg-surface-hover";
const accentButtonClass =
  "inline-flex h-8 items-center rounded-md border border-accent bg-accent-soft px-3 text-sm font-medium text-accent hover:bg-accent hover:text-accent-fg";
const dangerButtonClass =
  "inline-flex h-7 items-center rounded-md border border-danger px-2.5 font-mono text-[11px] font-medium text-danger hover:bg-surface-hover";
const labelClass =
  "flex flex-col gap-1 font-mono text-[10px] uppercase tracking-wide text-muted";

function cloneProfile(profile: CandidateProfile): CandidateProfile {
  return JSON.parse(JSON.stringify(profile)) as CandidateProfile;
}

function splitCommaList(value: string): string[] {
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function newProfileId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }
  return `profile-${Date.now().toString(36)}`;
}

async function fileToText(file: File): Promise<string> {
  const isPdf =
    file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
  if (!isPdf) {
    return file.text();
  }
  const buffer = await file.arrayBuffer();
  const decoded = new TextDecoder("utf-8").decode(buffer);
  const fragments = decoded.match(/\((?:\\.|[^()\\])*\)/g) ?? [];
  const extracted = fragments
    .map((fragment) =>
      fragment
        .slice(1, -1)
        .replace(/\\([()\\])/g, "$1")
        .replace(/\\n/g, " ")
        .replace(/\\r/g, " "),
    )
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  if (extracted.length >= 20) {
    return extracted;
  }
  return decoded
    .split("")
    .map((char) => {
      const code = char.charCodeAt(0);
      return code === 0x09 || code === 0x0a || code === 0x0d || code >= 0x20
        ? char
        : " ";
    })
    .join("");
}

interface StatusNotice {
  message: string;
  isError?: boolean;
}

let rowKeyCounter = 0;
function newRowKey(prefix: string): string {
  rowKeyCounter += 1;
  return `${prefix}-${rowKeyCounter}`;
}

function makeRowKeys(prefix: string, count: number): string[] {
  return Array.from({ length: count }, () => newRowKey(prefix));
}

function serializeDraftSnapshot(
  draft: CandidateProfile,
  resumeText: string,
): string {
  return JSON.stringify({ ...draft, resumeText: draft.resumeText || resumeText });
}

export function ProfileCareerTab({
  profiles: initialProfiles,
  defaultProfile,
}: {
  profiles: CandidateProfile[];
  defaultProfile: CandidateProfile;
}) {
  const [profiles, setProfiles] = useState<CandidateProfile[]>(initialProfiles);
  const [selectedId, setSelectedId] = useState(defaultProfile.id);
  const [draft, setDraft] = useState<CandidateProfile>(() =>
    cloneProfile(defaultProfile),
  );
  const [resumeText, setResumeText] = useState(defaultProfile.resumeText);
  const [baselineSnapshot, setBaselineSnapshot] = useState(() =>
    serializeDraftSnapshot(defaultProfile, defaultProfile.resumeText),
  );
  const [skillKeys, setSkillKeys] = useState<string[]>(() =>
    makeRowKeys("skill", defaultProfile.skills.length),
  );
  const [projectKeys, setProjectKeys] = useState<string[]>(() =>
    makeRowKeys("proj", defaultProfile.projects.length),
  );
  const [experienceKeys, setExperienceKeys] = useState<string[]>(() =>
    makeRowKeys("exp", defaultProfile.experience.length),
  );
  const [status, setStatus] = useState<StatusNotice | null>(null);
  const [saving, setSaving] = useState(false);

  const completeness = computeProfileCompleteness(draft);
  const isDirty = serializeDraftSnapshot(draft, resumeText) !== baselineSnapshot;

  const resetRowKeys = (profile: CandidateProfile) => {
    setSkillKeys(makeRowKeys("skill", profile.skills.length));
    setProjectKeys(makeRowKeys("proj", profile.projects.length));
    setExperienceKeys(makeRowKeys("exp", profile.experience.length));
  };

  const confirmDiscardIfDirty = (): boolean => {
    if (!isDirty) {
      return true;
    }
    if (typeof window === "undefined" || typeof window.confirm !== "function") {
      return true;
    }
    return window.confirm("You have unsaved profile changes. Discard them?");
  };

  const applySelectedProfile = (profile: CandidateProfile) => {
    const cloned = cloneProfile(profile);
    setSelectedId(cloned.id);
    setDraft(cloned);
    setResumeText(cloned.resumeText);
    setBaselineSnapshot(serializeDraftSnapshot(cloned, cloned.resumeText));
    resetRowKeys(cloned);
    setStatus(null);
  };

  const selectProfile = (profile: CandidateProfile) => {
    if (profile.id === selectedId) {
      return;
    }
    if (!confirmDiscardIfDirty()) {
      return;
    }
    applySelectedProfile(profile);
  };

  const startNewProfile = (skipConfirm = false) => {
    if (!skipConfirm && !confirmDiscardIfDirty()) {
      return;
    }
    const blank = buildDefaultCandidateProfile({
      id: newProfileId(),
      name: "New Profile",
      isDefault: profiles.length === 0,
    });
    setSelectedId(blank.id);
    setDraft(blank);
    setResumeText("");
    setBaselineSnapshot(serializeDraftSnapshot(blank, ""));
    resetRowKeys(blank);
    setStatus({ message: "New profile — fill the editor and save it." });
  };

  const setDefault = async (target: CandidateProfile) => {
    try {
      let response = await fetch("/api/profiles", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "set_default", profileId: target.id }),
      });
      if (!response.ok) {
        response = await fetch("/api/profiles", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...target, isDefault: true }),
        });
      }
      const data = (await response.json().catch(() => null)) as {
        ok?: boolean;
        profile?: CandidateProfile;
        error?: string;
      } | null;
      if (!response.ok) {
        setStatus({
          message: data?.error ?? "Could not set this profile as default.",
          isError: true,
        });
        return;
      }
      const updatedId = data?.profile?.id ?? target.id;
      setProfiles((current) =>
        current.map((entry) => ({
          ...entry,
          isDefault: entry.id === updatedId,
        })),
      );
      if (draft.id === updatedId) {
        setDraft((current) => {
          const next = { ...current, isDefault: true };
          setBaselineSnapshot(serializeDraftSnapshot(next, resumeText));
          return next;
        });
      }
      setStatus({ message: "Default profile updated." });
    } catch {
      setStatus({
        message: "Could not set this profile as default.",
        isError: true,
      });
    }
  };

  const removeProfile = async (target: CandidateProfile) => {
    if (
      typeof window !== "undefined" &&
      typeof window.confirm === "function" &&
      !window.confirm(`Delete profile "${target.name}"? This cannot be undone.`)
    ) {
      return;
    }
    try {
      const response = await fetch(
        `/api/profiles?profileId=${encodeURIComponent(target.id)}`,
        { method: "DELETE" },
      );
      if (!response.ok) {
        setStatus({
          message:
            "Could not delete this profile. Save it first, then delete it.",
          isError: true,
        });
        return;
      }
      const remaining = profiles.filter((entry) => entry.id !== target.id);
      setProfiles(remaining);
      if (selectedId === target.id) {
        const next = remaining.find((entry) => entry.isDefault) ?? remaining[0];
        if (next) {
          applySelectedProfile(next);
        } else {
          startNewProfile(true);
        }
      }
      setStatus({ message: "Profile deleted." });
    } catch {
      setStatus({
        message: "Could not delete this profile.",
        isError: true,
      });
    }
  };

  const saveProfile = async () => {
    setSaving(true);
    try {
      const payload: CandidateProfile = {
        ...draft,
        resumeText: draft.resumeText || resumeText,
        completeness,
      };
      const response = await fetch("/api/profiles", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await response.json().catch(() => null)) as {
        ok?: boolean;
        profile?: CandidateProfile;
        error?: string;
      } | null;
      if (!response.ok || !data?.profile) {
        setStatus({
          message: data?.error ?? "Could not save this profile.",
          isError: true,
        });
        return;
      }
      const saved = data.profile;
      setProfiles((current) => {
        const exists = current.some((entry) => entry.id === saved.id);
        const mapped = exists
          ? current.map((entry) =>
              entry.id === saved.id
                ? saved
                : saved.isDefault
                  ? { ...entry, isDefault: false }
                  : entry,
            )
          : [
              ...current.map((entry) =>
                saved.isDefault ? { ...entry, isDefault: false } : entry,
              ),
              saved,
            ];
        return mapped;
      });
      setSelectedId(saved.id);
      const cloned = cloneProfile(saved);
      setDraft(cloned);
      setResumeText(cloned.resumeText);
      setBaselineSnapshot(serializeDraftSnapshot(cloned, cloned.resumeText));
      resetRowKeys(cloned);
      setStatus({ message: "Profile saved." });
    } catch {
      setStatus({
        message: "Could not save this profile.",
        isError: true,
      });
    } finally {
      setSaving(false);
    }
  };

  const handleFile = async (file: File | undefined) => {
    if (!file) {
      return;
    }
    try {
      const text = await fileToText(file);
      setResumeText(text);
      setStatus({
        message: text.trim()
          ? "Resume file loaded. Review the text, then choose Parse Resume."
          : "No readable text was found in that file.",
        isError: !text.trim(),
      });
    } catch {
      setStatus({
        message: "Could not read that file.",
        isError: true,
      });
    }
  };

  const parseResume = () => {
    const text = resumeText.trim();
    if (!text) {
      setStatus({
        message: "Paste resume text or load a file first.",
        isError: true,
      });
      return;
    }
    const parsed = parseResumeText(text);
    const addedSkillCount = parsed.skills.filter(
      (s) => !draft.skills.some((ex) => ex.name.toLowerCase() === s.toLowerCase()),
    ).length;
    const addedProjectCount = parsed.projects.filter(
      (p) => !draft.projects.some((ex) => ex.name.toLowerCase() === p.name.toLowerCase()),
    ).length;
    const addedExperienceCount = parsed.internships.filter(
      (entry) =>
        !draft.experience.some(
          (ex) =>
            `${ex.role.toLowerCase()}|${ex.company.toLowerCase()}` ===
            `${entry.role.toLowerCase()}|${entry.company.toLowerCase()}`,
        ),
    ).length;
    setDraft((current) => {
      const skillNames = new Set(
        current.skills.map((skill) => skill.name.toLowerCase()),
      );
      const mergedSkills: CandidateSkill[] = [...current.skills];
      for (const skill of parsed.skills) {
        if (!skillNames.has(skill.toLowerCase())) {
          mergedSkills.push({ name: skill, level: "intermediate" });
          skillNames.add(skill.toLowerCase());
        }
      }
      const projectNames = new Set(
        current.projects.map((project) => project.name.toLowerCase()),
      );
      const mergedProjects: CandidateProject[] = [...current.projects];
      for (const project of parsed.projects) {
        if (!projectNames.has(project.name.toLowerCase())) {
          mergedProjects.push(project);
          projectNames.add(project.name.toLowerCase());
        }
      }
      const existingExpKeys = new Set(
        current.experience.map((entry) =>
          `${entry.role.toLowerCase()}|${entry.company.toLowerCase()}`,
        ),
      );
      const mergedExperience: CandidateExperience[] = [...current.experience];
      for (const entry of parsed.internships) {
        const key = `${entry.role.toLowerCase()}|${entry.company.toLowerCase()}`;
        if (!existingExpKeys.has(key)) {
          mergedExperience.push(entry);
          existingExpKeys.add(key);
        }
      }
      const mergedTitles = Array.from(
        new Set([...current.targetTitles, ...parsed.targetTitles]),
      );
      const next: CandidateProfile = {
        ...current,
        skills: mergedSkills,
        projects: mergedProjects,
        experience: mergedExperience,
        targetTitles: mergedTitles,
        educationLevel:
          parsed.educationLevel !== "unknown"
            ? parsed.educationLevel
            : current.educationLevel,
        degree: parsed.degree || current.degree,
        graduationYear: parsed.graduationYear ?? current.graduationYear,
        yearsExperience:
          parsed.yearsExperience > 0
            ? Math.max(current.yearsExperience, parsed.yearsExperience)
            : current.yearsExperience,
        links: { ...current.links, ...parsed.links },
        resumeText: text,
      };
      next.completeness = computeProfileCompleteness(next);
      return next;
    });
    if (addedSkillCount > 0) {
      setSkillKeys((current) => [...current, ...makeRowKeys("skill", addedSkillCount)]);
    }
    if (addedProjectCount > 0) {
      setProjectKeys((current) => [...current, ...makeRowKeys("proj", addedProjectCount)]);
    }
    if (addedExperienceCount > 0) {
      setExperienceKeys((current) => [...current, ...makeRowKeys("exp", addedExperienceCount)]);
    }
    setStatus({
      message: `Parsed resume: ${parsed.skills.length} skills, ${parsed.projects.length} projects, ${parsed.internships.length} experience entries found in the text. Review every field before saving — nothing was added that was not in the text.`,
    });
  };

  const toggleValue = <T extends string>(list: T[], value: T): T[] =>
    list.includes(value) ? list.filter((entry) => entry !== value) : [...list, value];

  const authorized = draft.workAuth.authorized === true;
  const sponsorshipRequired = draft.workAuth.sponsorshipRequired === true;
  const workAuthDetails =
    typeof draft.workAuth.details === "string" ? draft.workAuth.details : "";

  const updateWorkAuth = (patch: Record<string, unknown>) => {
    setDraft((current) => ({
      ...current,
      workAuth: { ...current.workAuth, ...patch },
    }));
  };

  const updateSkill = (index: number, patch: Partial<CandidateSkill>) => {
    setDraft((current) => ({
      ...current,
      skills: current.skills.map((skill, i) =>
        i === index ? { ...skill, ...patch } : skill,
      ),
    }));
  };

  const updateProject = (index: number, patch: Partial<CandidateProject>) => {
    setDraft((current) => ({
      ...current,
      projects: current.projects.map((project, i) =>
        i === index ? { ...project, ...patch } : project,
      ),
    }));
  };

  const updateExperience = (
    index: number,
    patch: Partial<CandidateExperience>,
  ) => {
    setDraft((current) => ({
      ...current,
      experience: current.experience.map((entry, i) =>
        i === index ? { ...entry, ...patch } : entry,
      ),
    }));
  };

  return (
    <section className="rounded-lg border border-hairline bg-surface-1">
      <div className="sticky top-11 z-20 flex flex-wrap items-center gap-2 rounded-t-lg border-b border-hairline bg-surface-1/95 px-3 py-2 backdrop-blur">
        <h2 className="text-sm font-semibold text-heading">Career Profiles</h2>
        <button
          type="button"
          onClick={() => startNewProfile()}
          className={buttonClass}
        >
          New Profile
        </button>
        <button
          type="button"
          disabled={saving}
          onClick={() => void saveProfile()}
          className={accentButtonClass}
        >
          {saving ? "Saving…" : isDirty ? "Save profile *" : "Save profile"}
        </button>
        {isDirty && !status ? (
          <span className="font-mono text-[11px] text-warn" role="status">
            Unsaved changes
          </span>
        ) : null}
        {status ? (
          <span
            className={`font-mono text-[11px] ${
              status.isError ? "text-danger" : "text-accent"
            }`}
            role="status"
            aria-live="polite"
          >
            {status.message}
          </span>
        ) : null}
      </div>

      <div className="space-y-3 p-3">
        <div>
          <p className={labelClass}>Profiles</p>
          <ul className="m-0 mt-1 list-none space-y-1.5 p-0">
            {profiles.map((profile) => (
              <li
                key={profile.id}
                className={`flex flex-wrap items-center gap-2 rounded-md border px-2 py-1.5 ${
                  profile.id === selectedId
                    ? "border-accent bg-accent-soft"
                    : "border-hairline bg-surface"
                }`}
              >
                <button
                  type="button"
                  onClick={() => selectProfile(profile)}
                  className="min-w-0 flex-1 text-left"
                >
                  <span className="block truncate text-sm font-medium text-heading">
                    {profile.name}
                  </span>
                  <span className="block font-mono text-[10px] tabular-nums text-muted">
                    {profile.completeness}% complete
                    {profile.targetTitles.length > 0
                      ? ` · ${profile.targetTitles.join(", ")}`
                      : ""}
                  </span>
                </button>
                {profile.isDefault ? (
                  <span className="rounded border border-accent bg-accent-soft px-1 py-0.5 font-mono text-[9px] uppercase tracking-wide text-accent">
                    Default
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => void setDefault(profile)}
                    className={buttonClass}
                  >
                    Set Default
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void removeProfile(profile)}
                  className={dangerButtonClass}
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
        </div>

        <div>
          <div className="flex items-center justify-between gap-2">
            <p className="font-mono text-[11px] text-body">
              Profile Completeness {completeness}%
            </p>
            <span className="font-mono text-[10px] text-muted">
              Live as you edit
            </span>
          </div>
          <div
            className="mt-1 h-2 overflow-hidden rounded-full border border-hairline bg-surface"
            role="progressbar"
            aria-valuenow={completeness}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Profile Completeness"
          >
            <div
              className="h-full bg-accent"
              style={{ width: `${completeness}%` }}
            />
          </div>
        </div>

        <div className="rounded-md border border-hairline bg-surface p-3">
          <h3 className="text-sm font-semibold text-heading">
            Resume Upload &amp; Parser
          </h3>
          <p className="mt-0.5 text-xs text-body">
            Load a .txt, .md, or readable-text .pdf file, or paste resume text.
            Parsing only surfaces skills, education, projects, experience, and
            links already present in that text.
          </p>
          <div className="mt-2 grid gap-2">
            <label className={labelClass}>
              Resume file
              <input
                type="file"
                accept=".txt,.md,.pdf,text/plain,text/markdown,application/pdf"
                onChange={(event) =>
                  void handleFile(event.target.files?.[0])
                }
                className={fieldClass}
              />
            </label>
            <label className={labelClass}>
              Resume text
              <textarea
                value={resumeText}
                onChange={(event) => setResumeText(event.target.value)}
                placeholder="Paste resume text here…"
                rows={6}
                className={textareaClass}
              />
            </label>
            <div>
              <button type="button" onClick={parseResume} className={buttonClass}>
                Parse Resume
              </button>
            </div>
          </div>
        </div>

        <div className="grid gap-2 sm:grid-cols-2">
          <label className={labelClass}>
            Profile name
            <input
              value={draft.name}
              onChange={(event) =>
                setDraft((current) => ({ ...current, name: event.target.value }))
              }
              placeholder="Full-stack Developer"
              className={fieldClass}
            />
          </label>
          <label className={labelClass}>
            Target job titles
            <input
              value={draft.targetTitles.join(", ")}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  targetTitles: splitCommaList(event.target.value),
                }))
              }
              placeholder="Full-stack Developer, Backend Developer"
              className={fieldClass}
            />
          </label>
          <label className={labelClass}>
            Preferred city locations
            <input
              value={draft.preferredLocations.join(", ")}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  preferredLocations: splitCommaList(event.target.value),
                }))
              }
              placeholder="Dehradun, Rishikesh, Remote India"
              className={fieldClass}
            />
          </label>
          <label className={labelClass}>
            Years of experience
            <input
              type="number"
              min={0}
              step={0.5}
              value={draft.yearsExperience || ""}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  yearsExperience: Number(event.target.value) || 0,
                }))
              }
              className={fieldClass}
            />
          </label>
          <label className={labelClass}>
            Education level
            <select
              value={
                (EDUCATION_LEVELS as readonly string[]).includes(
                  draft.educationLevel,
                )
                  ? draft.educationLevel
                  : "unknown"
              }
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  educationLevel: event.target.value,
                }))
              }
              className={fieldClass}
            >
              {EDUCATION_LEVELS.map((level) => (
                <option key={level} value={level}>
                  {level}
                </option>
              ))}
            </select>
          </label>
          <label className={labelClass}>
            Degree
            <input
              value={draft.degree}
              onChange={(event) =>
                setDraft((current) => ({ ...current, degree: event.target.value }))
              }
              placeholder="B.Tech in Computer Science"
              className={fieldClass}
            />
          </label>
          <label className={labelClass}>
            Graduation year
            <input
              type="number"
              min={1950}
              max={2100}
              value={draft.graduationYear ?? ""}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  graduationYear: event.target.value
                    ? Number(event.target.value)
                    : null,
                }))
              }
              className={fieldClass}
            />
          </label>
          <label className={labelClass}>
            Salary minimum
            <input
              type="number"
              min={0}
              value={draft.salaryMin ?? ""}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  salaryMin: event.target.value
                    ? Number(event.target.value)
                    : null,
                }))
              }
              className={fieldClass}
            />
          </label>
          <label className={labelClass}>
            Salary currency
            <input
              value={draft.salaryCurrency}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  salaryCurrency: event.target.value.toUpperCase().slice(0, 3),
                }))
              }
              placeholder="INR"
              className={fieldClass}
            />
          </label>
          <label className={labelClass}>
            Excluded skills
            <input
              value={draft.excludedSkills.join(", ")}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  excludedSkills: splitCommaList(event.target.value),
                }))
              }
              placeholder="Skills to avoid"
              className={fieldClass}
            />
          </label>
          <label className={labelClass}>
            Target companies
            <input
              value={draft.companies.join(", ")}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  companies: splitCommaList(event.target.value),
                }))
              }
              placeholder="Companies you care about"
              className={fieldClass}
            />
          </label>
        </div>

        <ToggleGroup
          label="Roles"
          options={ROLE_CATEGORIES.map((value) => ({
            value,
            label: ROLE_LABELS[value],
          }))}
          selected={draft.roles}
          onToggle={(value) =>
            setDraft((current) => ({
              ...current,
              roles: toggleValue(current.roles, value as RoleCategory),
            }))
          }
        />
        <ToggleGroup
          label="Work modes"
          options={WORK_MODES.map((value) => ({
            value,
            label: MODE_LABELS[value],
          }))}
          selected={draft.workModes}
          onToggle={(value) =>
            setDraft((current) => ({
              ...current,
              workModes: toggleValue(current.workModes, value as WorkMode),
            }))
          }
        />
        <ToggleGroup
          label="Regions"
          options={REGIONS.map((value) => ({
            value,
            label: REGION_LABELS[value],
          }))}
          selected={draft.regions}
          onToggle={(value) =>
            setDraft((current) => ({
              ...current,
              regions: toggleValue(current.regions, value as Region),
            }))
          }
        />
        <ToggleGroup
          label="Experience levels"
          options={EXPERIENCE_LEVELS.map((value) => ({
            value,
            label: EXPERIENCE_LABELS[value],
          }))}
          selected={draft.experienceLevels}
          onToggle={(value) =>
            setDraft((current) => ({
              ...current,
              experienceLevels: toggleValue(
                current.experienceLevels,
                value as ExperienceLevel,
              ),
            }))
          }
        />

        <div>
          <p className={labelClass}>Technical skills</p>
          <ul className="m-0 mt-1 list-none space-y-1.5 p-0">
            {draft.skills.map((skill, index) => (
              <li
                key={skillKeys[index] ?? `skill-fallback-${index}`}
                className="flex flex-wrap gap-1.5"
              >
                <input
                  value={skill.name}
                  onChange={(event) =>
                    updateSkill(index, { name: event.target.value })
                  }
                  placeholder="Skill name"
                  aria-label="Skill name"
                  className={`${fieldClass} flex-1`}
                />
                <select
                  value={skill.level}
                  onChange={(event) =>
                    updateSkill(index, {
                      level: event.target.value as SkillLevel,
                    })
                  }
                  aria-label="Skill proficiency"
                  className={fieldClass}
                >
                  {SKILL_LEVELS.map((level) => (
                    <option key={level} value={level}>
                      {level}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => {
                    setDraft((current) => ({
                      ...current,
                      skills: current.skills.filter((_, i) => i !== index),
                    }));
                    setSkillKeys((current) =>
                      current.filter((_, i) => i !== index),
                    );
                  }}
                  className={dangerButtonClass}
                >
                  Remove skill
                </button>
              </li>
            ))}
          </ul>
          <button
            type="button"
            onClick={() => {
              setDraft((current) => ({
                ...current,
                skills: [
                  ...current.skills,
                  { name: "", level: "intermediate" as SkillLevel },
                ],
              }));
              setSkillKeys((current) => [...current, newRowKey("skill")]);
            }}
            className={`${buttonClass} mt-2`}
          >
            Add skill
          </button>
        </div>

        <label className={labelClass}>
          Learning skills (comma-separated, not counted as known skills)
          <input
            value={(draft.learningSkills ?? []).join(", ")}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                learningSkills: splitCommaList(event.target.value),
              }))
            }
            placeholder="kubernetes, rust, graphql"
            className={fieldClass}
          />
        </label>

        <div>
          <p className={labelClass}>Projects</p>
          <ul className="m-0 mt-1 list-none space-y-2 p-0">
            {draft.projects.map((project, index) => (
              <li
                key={projectKeys[index] ?? `proj-fallback-${index}`}
                className="rounded-md border border-hairline bg-surface p-2"
              >
                <div className="grid gap-2 sm:grid-cols-2">
                  <label className={labelClass}>
                    Project name
                    <input
                      value={project.name}
                      onChange={(event) =>
                        updateProject(index, { name: event.target.value })
                      }
                      className={fieldClass}
                    />
                  </label>
                  <label className={labelClass}>
                    Project URL
                    <input
                      value={project.url ?? ""}
                      onChange={(event) =>
                        updateProject(index, { url: event.target.value })
                      }
                      placeholder="https://…"
                      className={fieldClass}
                    />
                  </label>
                  <label className={labelClass}>
                    Tech
                    <input
                      value={project.tech.join(", ")}
                      onChange={(event) =>
                        updateProject(index, {
                          tech: splitCommaList(event.target.value),
                        })
                      }
                      placeholder="TypeScript, React"
                      className={fieldClass}
                    />
                  </label>
                  <label className={labelClass}>
                    Summary
                    <input
                      value={project.summary}
                      onChange={(event) =>
                        updateProject(index, { summary: event.target.value })
                      }
                      className={fieldClass}
                    />
                  </label>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setDraft((current) => ({
                      ...current,
                      projects: current.projects.filter((_, i) => i !== index),
                    }));
                    setProjectKeys((current) =>
                      current.filter((_, i) => i !== index),
                    );
                  }}
                  className={`${dangerButtonClass} mt-2`}
                >
                  Remove project
                </button>
              </li>
            ))}
          </ul>
          <button
            type="button"
            onClick={() => {
              setDraft((current) => ({
                ...current,
                projects: [
                  ...current.projects,
                  { name: "", summary: "", tech: [] },
                ],
              }));
              setProjectKeys((current) => [...current, newRowKey("proj")]);
            }}
            className={`${buttonClass} mt-2`}
          >
            Add project
          </button>
        </div>

        <div>
          <p className={labelClass}>Internships &amp; employment history</p>
          <ul className="m-0 mt-1 list-none space-y-2 p-0">
            {draft.experience.map((entry, index) => (
              <li
                key={experienceKeys[index] ?? `exp-fallback-${index}`}
                className="rounded-md border border-hairline bg-surface p-2"
              >
                <div className="grid gap-2 sm:grid-cols-2">
                  <label className={labelClass}>
                    Role
                    <input
                      value={entry.role}
                      onChange={(event) =>
                        updateExperience(index, { role: event.target.value })
                      }
                      className={fieldClass}
                    />
                  </label>
                  <label className={labelClass}>
                    Company
                    <input
                      value={entry.company}
                      onChange={(event) =>
                        updateExperience(index, { company: event.target.value })
                      }
                      className={fieldClass}
                    />
                  </label>
                  <label className={labelClass}>
                    Duration
                    <input
                      value={entry.duration}
                      onChange={(event) =>
                        updateExperience(index, {
                          duration: event.target.value,
                        })
                      }
                      placeholder="Jan 2025 - Jun 2025"
                      className={fieldClass}
                    />
                  </label>
                  <label className={labelClass}>
                    Type
                    <select
                      value={entry.type}
                      onChange={(event) =>
                        updateExperience(index, {
                          type: event.target.value as CandidateExperience["type"],
                        })
                      }
                      className={fieldClass}
                    >
                      <option value="internship">Internship</option>
                      <option value="fulltime">Full-time</option>
                      <option value="freelance">Freelance</option>
                    </select>
                  </label>
                  <label className={`${labelClass} sm:col-span-2`}>
                    Summary
                    <input
                      value={entry.summary}
                      onChange={(event) =>
                        updateExperience(index, { summary: event.target.value })
                      }
                      className={fieldClass}
                    />
                  </label>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setDraft((current) => ({
                      ...current,
                      experience: current.experience.filter(
                        (_, i) => i !== index,
                      ),
                    }));
                    setExperienceKeys((current) =>
                      current.filter((_, i) => i !== index),
                    );
                  }}
                  className={`${dangerButtonClass} mt-2`}
                >
                  Remove experience
                </button>
              </li>
            ))}
          </ul>
          <button
            type="button"
            onClick={() => {
              setDraft((current) => ({
                ...current,
                experience: [
                  ...current.experience,
                  {
                    role: "",
                    company: "",
                    duration: "",
                    summary: "",
                    type: "internship" as const,
                  },
                ],
              }));
              setExperienceKeys((current) => [...current, newRowKey("exp")]);
            }}
            className={`${buttonClass} mt-2`}
          >
            Add experience
          </button>
        </div>

        <div className="grid gap-2 sm:grid-cols-3">
          <label className={labelClass}>
            GitHub link
            <input
              value={draft.links.github ?? ""}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  links: { ...current.links, github: event.target.value },
                }))
              }
              placeholder="https://github.com/…"
              className={fieldClass}
            />
          </label>
          <label className={labelClass}>
            LinkedIn link
            <input
              value={draft.links.linkedin ?? ""}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  links: { ...current.links, linkedin: event.target.value },
                }))
              }
              placeholder="https://linkedin.com/in/…"
              className={fieldClass}
            />
          </label>
          <label className={labelClass}>
            Portfolio link
            <input
              value={draft.links.portfolio ?? ""}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  links: { ...current.links, portfolio: event.target.value },
                }))
              }
              placeholder="https://…"
              className={fieldClass}
            />
          </label>
        </div>

        <div className="rounded-md border border-hairline bg-surface p-3">
          <p className="font-mono text-[10px] uppercase tracking-wide text-muted">
            Work authorization
          </p>
          <div className="mt-2 flex flex-wrap gap-4">
            <label className="flex cursor-pointer items-center gap-2 text-sm text-body">
              <input
                type="checkbox"
                checked={authorized}
                onChange={(event) =>
                  updateWorkAuth({ authorized: event.target.checked })
                }
                className="h-3.5 w-3.5"
              />
              Authorized to work
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-sm text-body">
              <input
                type="checkbox"
                checked={sponsorshipRequired}
                onChange={(event) =>
                  updateWorkAuth({
                    sponsorshipRequired: event.target.checked,
                  })
                }
                className="h-3.5 w-3.5"
              />
              Requires sponsorship
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-sm text-body">
              <input
                type="checkbox"
                checked={draft.salaryOnly}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    salaryOnly: event.target.checked,
                  }))
                }
                className="h-3.5 w-3.5"
              />
              Only roles with salary
            </label>
          </div>
          <label className={`${labelClass} mt-2`}>
            Work authorization details
            <input
              value={workAuthDetails}
              onChange={(event) =>
                updateWorkAuth({ details: event.target.value })
              }
              placeholder="Country, visa status, or notes"
              className={fieldClass}
            />
          </label>
        </div>

      </div>
    </section>
  );
}

function ToggleGroup({
  label,
  options,
  selected,
  onToggle,
}: {
  label: string;
  options: Array<{ value: string; label: string }>;
  selected: string[];
  onToggle: (value: string) => void;
}) {
  return (
    <div>
      <p className={labelClass}>{label}</p>
      <div className="mt-1 flex flex-wrap gap-1.5">
        {options.map((option) => {
          const active = selected.includes(option.value);
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={active}
              onClick={() => onToggle(option.value)}
              className={`inline-flex h-6 items-center justify-center rounded border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                active
                  ? "border-accent bg-accent-soft text-accent"
                  : "border-hairline bg-surface-2 text-heading hover:bg-surface-hover"
              }`}
            >
              {option.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
