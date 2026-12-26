import { and, desc, eq } from "drizzle-orm";
import { getDb } from "../db/queries";
import {
  candidateProfiles,
  jobApplications,
  type CandidateProfileRow,
} from "../db/schema";
import {
  loadUserInterests,
  hasConfiguredInterests,
  isNonSkillToken,
  extractWorkModesFromSkills,
} from "./interests";
import {
  buildDefaultCandidateProfile,
  computeProfileCompleteness,
  profileFromInterests,
  type CandidateExperience,
  type CandidateProfile,
  type CandidateProject,
  type CandidateSkill,
  type SkillLevel,
} from "./matching";
import { normalizeSkill } from "./skillGraph";
import {
  EXPERIENCE_LEVELS,
  REGIONS,
  ROLE_CATEGORIES,
  WORK_MODES,
  type ExperienceLevel,
  type Region,
  type RoleCategory,
  type WorkMode,
} from "./validation";

export const MAX_CANDIDATE_PROFILES = 10;

const PROFILE_ID_PATTERN = /^[A-Za-z0-9:._-]{1,128}$/;
const MAX_LIST_ITEMS = 50;
const MAX_STRING_LENGTH = 200;
const SKILL_LEVELS: readonly SkillLevel[] = [
  "beginner",
  "familiar",
  "intermediate",
  "advanced",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJsonArray(value: string | null | undefined): unknown[] {
  if (!value) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseJsonObject(value: string | null | undefined): Record<string, unknown> {
  if (!value) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function cleanString(value: unknown, maxLength = MAX_STRING_LENGTH): string {
  if (typeof value !== "string") {
    return "";
  }
  return Array.from(value, (char) => {
    const code = char.charCodeAt(0);
    return code <= 0x1f || code === 0x7f ? " " : char;
  })
    .join("")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function cleanStringArray(
  value: unknown,
  maxItems = MAX_LIST_ITEMS,
  maxLength = MAX_STRING_LENGTH,
): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") {
      continue;
    }
    const cleaned = cleanString(entry, maxLength);
    if (
      cleaned &&
      !result.some((existing) => existing.toLowerCase() === cleaned.toLowerCase())
    ) {
      result.push(cleaned);
    }
    if (result.length >= maxItems) {
      break;
    }
  }
  return result;
}

function cleanEnumArray<T extends string>(
  value: unknown,
  allowed: readonly T[],
  maxItems = MAX_LIST_ITEMS,
): T[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const result: T[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") {
      continue;
    }
    const normalized = entry.trim().toLowerCase();
    if (
      (allowed as readonly string[]).includes(normalized) &&
      !result.includes(normalized as T)
    ) {
      result.push(normalized as T);
    }
    if (result.length >= maxItems) {
      break;
    }
  }
  return result;
}

function normalizeSkills(value: unknown): CandidateSkill[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const result: CandidateSkill[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    let name = "";
    let level: SkillLevel = "intermediate";
    let years: number | undefined;
    if (typeof entry === "string") {
      name = entry;
    } else if (isRecord(entry)) {
      const rawName = entry.name ?? entry.skill;
      name = typeof rawName === "string" ? rawName : "";
      if (
        typeof entry.level === "string" &&
        (SKILL_LEVELS as readonly string[]).includes(
          entry.level.trim().toLowerCase(),
        )
      ) {
        level = entry.level.trim().toLowerCase() as SkillLevel;
      }
      if (typeof entry.years === "number" && Number.isFinite(entry.years)) {
        years = Math.max(0, Math.min(60, entry.years));
      }
    }
    const cleaned = cleanString(name, 64);
    const normalized = normalizeSkill(cleaned);
    if (!cleaned || !normalized || seen.has(normalized)) {
      continue;
    }
    if (isNonSkillToken(normalized)) {
      continue;
    }
    seen.add(normalized);
    result.push({
      name: cleaned,
      level,
      ...(years !== undefined ? { years } : {}),
    });
    if (result.length >= MAX_LIST_ITEMS) {
      break;
    }
  }
  return result;
}

function normalizeProjects(value: unknown): CandidateProject[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const result: CandidateProject[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) {
      continue;
    }
    const name = cleanString(entry.name, 120);
    const summary = cleanString(entry.summary ?? entry.description, 500);
    if (!name && !summary) {
      continue;
    }
    const url = cleanString(entry.url, 500);
    result.push({
      name: name || "Project",
      summary,
      tech: cleanStringArray(entry.tech ?? entry.technologies, 20, 64),
      ...(url ? { url } : {}),
    });
    if (result.length >= 20) {
      break;
    }
  }
  return result;
}

function normalizeExperience(value: unknown): CandidateExperience[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const result: CandidateExperience[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) {
      continue;
    }
    const role = cleanString(entry.role ?? entry.title, 120);
    const company = cleanString(entry.company, 120);
    if (!role && !company) {
      continue;
    }
    const rawType =
      typeof entry.type === "string" ? entry.type.trim().toLowerCase() : "";
    const type: CandidateExperience["type"] =
      rawType === "internship"
        ? "internship"
        : rawType === "freelance"
          ? "freelance"
          : "fulltime";
    result.push({
      role,
      company,
      duration: cleanString(entry.duration ?? entry.period, 120),
      summary: cleanString(entry.summary ?? entry.description, 500),
      type,
    });
    if (result.length >= 30) {
      break;
    }
  }
  return result;
}

function normalizeStringRecord(value: unknown): Record<string, string> {
  if (!isRecord(value)) {
    return {};
  }
  const result: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (typeof raw !== "string") {
      continue;
    }
    const cleanedKey = cleanString(key, 40).toLowerCase();
    const cleanedValue = cleanString(raw, 500);
    if (cleanedKey && cleanedValue) {
      result[cleanedKey] = cleanedValue;
    }
  }
  return result;
}

function normalizeUnknownRecord(value: unknown): Record<string, unknown> {
  if (isRecord(value)) {
    return value;
  }
  return {};
}

function sanitizeProfileBody(
  input: unknown,
  base: CandidateProfile,
): CandidateProfile {
  const record = isRecord(input) ? input : {};
  const has = (key: string): boolean =>
    Object.prototype.hasOwnProperty.call(record, key) &&
    record[key] !== undefined;

  const experienceLevelsRaw = has("experienceLevels")
    ? Array.isArray(record.experienceLevels)
      ? record.experienceLevels.flatMap((entry) => {
          if (typeof entry !== "string") {
            return [];
          }
          return entry.trim().toLowerCase() === "beginner"
            ? ["internship", "fresher"]
            : [entry];
        })
      : []
    : base.experienceLevels;

  const graduationRaw = has("graduationYear")
    ? record.graduationYear
    : base.graduationYear;
  const graduationYear =
    typeof graduationRaw === "number" &&
    Number.isFinite(graduationRaw) &&
    graduationRaw >= 1950 &&
    graduationRaw <= 2100
      ? Math.round(graduationRaw)
      : graduationRaw === null
        ? null
        : base.graduationYear;

  const yearsRaw = has("yearsExperience")
    ? record.yearsExperience
    : base.yearsExperience;
  const yearsExperience =
    typeof yearsRaw === "number" && Number.isFinite(yearsRaw)
      ? Math.max(0, Math.min(60, yearsRaw))
      : base.yearsExperience;

  const salaryRaw = has("salaryMin") ? record.salaryMin : base.salaryMin;
  const salaryMin =
    typeof salaryRaw === "number" &&
    Number.isFinite(salaryRaw) &&
    salaryRaw >= 0
      ? Math.round(salaryRaw)
      : salaryRaw === null
        ? null
        : base.salaryMin;

  const currencyRaw = has("salaryCurrency")
    ? record.salaryCurrency
    : base.salaryCurrency;
  const salaryCurrency =
    typeof currencyRaw === "string" && currencyRaw.trim()
      ? currencyRaw.trim().toUpperCase().slice(0, 3)
      : "USD";

  const hasSkills = has("skills");
  let workModes: WorkMode[];
  if (has("workModes")) {
    workModes = cleanEnumArray<WorkMode>(record.workModes, WORK_MODES);
  } else if (base.workModes.length > 0) {
    workModes = base.workModes;
  } else if (hasSkills) {
    workModes = extractWorkModesFromSkills(record.skills);
  } else {
    workModes = [];
  }

  const next: CandidateProfile = {
    id: base.id,
    name: has("name")
      ? cleanString(record.name, 100) || base.name
      : base.name,
    isDefault: has("isDefault")
      ? record.isDefault === true
      : base.isDefault,
    targetTitles: has("targetTitles")
      ? cleanStringArray(record.targetTitles, 20, 120)
      : base.targetTitles,
    roles: has("roles")
      ? cleanEnumArray<RoleCategory>(record.roles, ROLE_CATEGORIES)
      : base.roles,
    workModes,
    regions: has("regions")
      ? cleanEnumArray<Region>(record.regions, REGIONS)
      : base.regions,
    preferredLocations: has("preferredLocations")
      ? cleanStringArray(record.preferredLocations, 20, 120)
      : base.preferredLocations,
    experienceLevels: has("experienceLevels")
      ? cleanEnumArray<ExperienceLevel>(
          experienceLevelsRaw,
          EXPERIENCE_LEVELS,
        )
      : base.experienceLevels,
    yearsExperience,
    educationLevel: has("educationLevel")
      ? cleanString(record.educationLevel, 60).toLowerCase() || "unknown"
      : base.educationLevel,
    degree: has("degree") ? cleanString(record.degree, 120) : base.degree,
    graduationYear,
    skills: has("skills") ? normalizeSkills(record.skills) : base.skills,
    learningSkills: has("learningSkills")
      ? cleanStringArray(record.learningSkills, 50, 64).filter(
          (token) => !isNonSkillToken(token.toLowerCase()),
        )
      : base.learningSkills,
    excludedSkills: has("excludedSkills")
      ? cleanStringArray(record.excludedSkills, 50, 64).filter(
          (token) => !isNonSkillToken(token.toLowerCase()),
        )
      : base.excludedSkills,
    projects: has("projects")
      ? normalizeProjects(record.projects)
      : base.projects,
    experience: has("experience")
      ? normalizeExperience(record.experience)
      : base.experience,
    links: has("links")
      ? normalizeStringRecord(record.links)
      : base.links,
    resumeText: has("resumeText")
      ? typeof record.resumeText === "string"
        ? Array.from(record.resumeText, (char) => {
            const code = char.charCodeAt(0);
            const keep = code === 0x09 || code === 0x0a || code === 0x0d;
            return (code <= 0x1f && !keep) || code === 0x7f ? " " : char;
          })
            .join("")
            .slice(0, 20_000)
        : base.resumeText
      : base.resumeText,
    salaryMin,
    salaryCurrency,
    salaryOnly: has("salaryOnly")
      ? record.salaryOnly === true
      : base.salaryOnly,
    workAuth: has("workAuth")
      ? normalizeUnknownRecord(record.workAuth)
      : base.workAuth,
    companies: has("companies")
      ? cleanStringArray(record.companies, 50, 120).map((company) =>
          company.toLowerCase(),
        )
      : base.companies,
    completeness: 0,
  };
  next.completeness = computeProfileCompleteness(next);
  return next;
}

function rowToProfile(row: CandidateProfileRow): CandidateProfile {
  const base = buildDefaultCandidateProfile({
    id: row.id,
    name: row.name,
    isDefault: row.isDefault,
  });
  return sanitizeProfileBody(
    {
      targetTitles: parseJsonArray(row.targetTitlesJson),
      roles: parseJsonArray(row.rolesJson),
      workModes: parseJsonArray(row.workModesJson),
      regions: parseJsonArray(row.regionsJson),
      preferredLocations: parseJsonArray(row.preferredLocationsJson),
      experienceLevels: parseJsonArray(row.experienceLevelsJson),
      yearsExperience: row.yearsExperience,
      educationLevel: row.educationLevel,
      degree: row.degree,
      graduationYear: row.graduationYear,
      skills: parseJsonArray(row.skillsJson),
      learningSkills: parseJsonArray(row.learningSkillsJson),
      excludedSkills: parseJsonArray(row.excludedSkillsJson),
      projects: parseJsonArray(row.projectsJson),
      experience: parseJsonArray(row.experienceJson),
      links: parseJsonObject(row.linksJson),
      resumeText: row.resumeText,
      salaryMin: row.salaryMin,
      salaryCurrency: row.salaryCurrency,
      salaryOnly: row.salaryOnly,
      workAuth: parseJsonObject(row.workAuthJson),
      companies: parseJsonArray(row.companiesJson),
    },
    base,
  );
}

function generateProfileId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }
  return `profile-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

async function fallbackProfile(env: Env, userId: string): Promise<CandidateProfile> {
  const interests = await loadUserInterests(env, userId);
  if (hasConfiguredInterests(interests)) {
    return profileFromInterests(interests);
  }
  return buildDefaultCandidateProfile({ id: "default", name: "Default Profile" });
}

export async function listCandidateProfiles(
  env: Env,
  userId: string,
): Promise<CandidateProfile[]> {
  const rows = await getDb(env.DB)
    .select()
    .from(candidateProfiles)
    .where(eq(candidateProfiles.userId, userId))
    .orderBy(desc(candidateProfiles.isDefault), desc(candidateProfiles.updatedAt));
  if (rows.length === 0) {
    return [await fallbackProfile(env, userId)];
  }
  return rows.map(rowToProfile);
}

export async function getDefaultCandidateProfile(
  env: Env,
  userId: string,
): Promise<CandidateProfile> {
  const profiles = await listCandidateProfiles(env, userId);
  return profiles.find((profile) => profile.isDefault) ?? profiles[0]!;
}

export async function upsertCandidateProfile(
  env: Env,
  userId: string,
  input: unknown,
  now: string = new Date().toISOString(),
): Promise<CandidateProfile> {
  const record = isRecord(input) ? input : {};
  const rawId = record.id ?? record.profileId ?? record.profile_id;
  let profileId: string;
  if (rawId !== undefined && rawId !== null && rawId !== "") {
    if (typeof rawId !== "string" || !PROFILE_ID_PATTERN.test(rawId.trim())) {
      throw new Error("invalid_profile_id");
    }
    profileId = rawId.trim();
  } else {
    profileId = generateProfileId();
  }

  const db = getDb(env.DB);
  const existingByIdRows = await db
    .select()
    .from(candidateProfiles)
    .where(eq(candidateProfiles.id, profileId))
    .limit(1);
  const existingById = existingByIdRows[0];
  if (existingById && existingById.userId !== userId) {
    throw new Error("profile_id_conflict");
  }
  const existing = existingById;

  if (!existing) {
    const allRows = await db
      .select({ id: candidateProfiles.id })
      .from(candidateProfiles)
      .where(eq(candidateProfiles.userId, userId));
    if (allRows.length >= MAX_CANDIDATE_PROFILES) {
      throw new Error("profile_limit_reached");
    }
  }

  const base = existing
    ? rowToProfile(existing)
    : buildDefaultCandidateProfile({
        id: profileId,
        name: typeof record.name === "string" ? record.name : "Profile",
        isDefault: record.isDefault === true,
      });
  const next = sanitizeProfileBody(
    { ...record, id: profileId },
    base,
  );
  next.id = profileId;
  if (!existing) {
    const persistedCount = await db
      .select({ id: candidateProfiles.id })
      .from(candidateProfiles)
      .where(eq(candidateProfiles.userId, userId));
    if (!isRecord(record) || record.isDefault === undefined) {
      next.isDefault = persistedCount.length === 0;
    }
    if (persistedCount.length === 0) {
      next.isDefault = true;
    }
  }
  if (next.isDefault) {
    await db
      .update(candidateProfiles)
      .set({ isDefault: false, updatedAt: now })
      .where(eq(candidateProfiles.userId, userId));
  }

  const createdAt = existing?.createdAt ?? now;
  const values = {
    id: profileId,
    userId,
    name: next.name,
    isDefault: next.isDefault,
    targetTitlesJson: JSON.stringify(next.targetTitles),
    rolesJson: JSON.stringify(next.roles),
    workModesJson: JSON.stringify(next.workModes),
    regionsJson: JSON.stringify(next.regions),
    preferredLocationsJson: JSON.stringify(next.preferredLocations),
    experienceLevelsJson: JSON.stringify(next.experienceLevels),
    yearsExperience: next.yearsExperience,
    educationLevel: next.educationLevel,
    degree: next.degree,
    graduationYear: next.graduationYear,
    skillsJson: JSON.stringify(next.skills),
    learningSkillsJson: JSON.stringify(next.learningSkills),
    excludedSkillsJson: JSON.stringify(next.excludedSkills),
    projectsJson: JSON.stringify(next.projects),
    experienceJson: JSON.stringify(next.experience),
    linksJson: JSON.stringify(next.links),
    resumeText: next.resumeText,
    salaryMin: next.salaryMin,
    salaryCurrency: next.salaryCurrency,
    salaryOnly: next.salaryOnly,
    workAuthJson: JSON.stringify(next.workAuth),
    companiesJson: JSON.stringify(next.companies),
    completeness: next.completeness,
    createdAt,
    updatedAt: now,
  };

  if (existing) {
    await db
      .update(candidateProfiles)
      .set({
        name: values.name,
        isDefault: values.isDefault,
        targetTitlesJson: values.targetTitlesJson,
        rolesJson: values.rolesJson,
        workModesJson: values.workModesJson,
        regionsJson: values.regionsJson,
        preferredLocationsJson: values.preferredLocationsJson,
        experienceLevelsJson: values.experienceLevelsJson,
        yearsExperience: values.yearsExperience,
        educationLevel: values.educationLevel,
        degree: values.degree,
        graduationYear: values.graduationYear,
        skillsJson: values.skillsJson,
        learningSkillsJson: values.learningSkillsJson,
        excludedSkillsJson: values.excludedSkillsJson,
        projectsJson: values.projectsJson,
        experienceJson: values.experienceJson,
        linksJson: values.linksJson,
        resumeText: values.resumeText,
        salaryMin: values.salaryMin,
        salaryCurrency: values.salaryCurrency,
        salaryOnly: values.salaryOnly,
        workAuthJson: values.workAuthJson,
        companiesJson: values.companiesJson,
        completeness: values.completeness,
        updatedAt: values.updatedAt,
      })
      .where(
        and(
          eq(candidateProfiles.id, profileId),
          eq(candidateProfiles.userId, userId),
        ),
      );
  } else {
    const upserted = await db
      .insert(candidateProfiles)
      .values(values)
      .onConflictDoUpdate({
        target: candidateProfiles.id,
        setWhere: and(
          eq(candidateProfiles.id, profileId),
          eq(candidateProfiles.userId, userId),
        ),
        set: {
          name: values.name,
          isDefault: values.isDefault,
          targetTitlesJson: values.targetTitlesJson,
          rolesJson: values.rolesJson,
          workModesJson: values.workModesJson,
          regionsJson: values.regionsJson,
          preferredLocationsJson: values.preferredLocationsJson,
          experienceLevelsJson: values.experienceLevelsJson,
          yearsExperience: values.yearsExperience,
          educationLevel: values.educationLevel,
          degree: values.degree,
          graduationYear: values.graduationYear,
          skillsJson: values.skillsJson,
          learningSkillsJson: values.learningSkillsJson,
          excludedSkillsJson: values.excludedSkillsJson,
          projectsJson: values.projectsJson,
          experienceJson: values.experienceJson,
          linksJson: values.linksJson,
          resumeText: values.resumeText,
          salaryMin: values.salaryMin,
          salaryCurrency: values.salaryCurrency,
          salaryOnly: values.salaryOnly,
          workAuthJson: values.workAuthJson,
          companiesJson: values.companiesJson,
          completeness: values.completeness,
          updatedAt: values.updatedAt,
        },
      })
      .returning({ id: candidateProfiles.id });
    if (upserted.length === 0) {
      throw new Error("profile_id_conflict");
    }
  }

  if (!next.isDefault && existing?.isDefault) {
    const defaults = await db
      .select({ id: candidateProfiles.id })
      .from(candidateProfiles)
      .where(
        and(
          eq(candidateProfiles.userId, userId),
          eq(candidateProfiles.isDefault, true),
        ),
      )
      .limit(1);
    if (defaults.length === 0) {
      const fallbackRows = await db
        .select({ id: candidateProfiles.id })
        .from(candidateProfiles)
        .where(eq(candidateProfiles.userId, userId))
        .orderBy(desc(candidateProfiles.updatedAt))
        .limit(1);
      if (fallbackRows[0]) {
        await db
          .update(candidateProfiles)
          .set({ isDefault: true, updatedAt: now })
          .where(
            and(
              eq(candidateProfiles.userId, userId),
              eq(candidateProfiles.id, fallbackRows[0].id),
            ),
          );
      }
    }
  }

  return next;
}

export async function setDefaultCandidateProfile(
  env: Env,
  userId: string,
  profileId: string,
  now: string = new Date().toISOString(),
): Promise<CandidateProfile | null> {
  if (typeof profileId !== "string" || !PROFILE_ID_PATTERN.test(profileId)) {
    return null;
  }
  const db = getDb(env.DB);
  const rows = await db
    .select()
    .from(candidateProfiles)
    .where(
      and(
        eq(candidateProfiles.userId, userId),
        eq(candidateProfiles.id, profileId),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) {
    return null;
  }
  await db
    .update(candidateProfiles)
    .set({ isDefault: false, updatedAt: now })
    .where(eq(candidateProfiles.userId, userId));
  await db
    .update(candidateProfiles)
    .set({ isDefault: true, updatedAt: now })
    .where(
      and(
        eq(candidateProfiles.userId, userId),
        eq(candidateProfiles.id, profileId),
      ),
    );
  return rowToProfile({ ...row, isDefault: true, updatedAt: now });
}

export async function deleteCandidateProfile(
  env: Env,
  userId: string,
  profileId: string,
): Promise<boolean> {
  if (typeof profileId !== "string" || !PROFILE_ID_PATTERN.test(profileId)) {
    return false;
  }
  const db = getDb(env.DB);
  const deleted = await db
    .delete(candidateProfiles)
    .where(
      and(
        eq(candidateProfiles.userId, userId),
        eq(candidateProfiles.id, profileId),
      ),
    )
    .returning({
      id: candidateProfiles.id,
      isDefault: candidateProfiles.isDefault,
    });
  const removed = deleted[0];
  if (!removed) {
    return false;
  }
  await db
    .update(jobApplications)
    .set({ profileId: null })
    .where(
      and(
        eq(jobApplications.userId, userId),
        eq(jobApplications.profileId, profileId),
      ),
    );
  if (removed.isDefault) {
    const fallbackRows = await db
      .select({ id: candidateProfiles.id })
      .from(candidateProfiles)
      .where(eq(candidateProfiles.userId, userId))
      .orderBy(desc(candidateProfiles.updatedAt))
      .limit(1);
    if (fallbackRows[0]) {
      await db
        .update(candidateProfiles)
        .set({ isDefault: true, updatedAt: new Date().toISOString() })
        .where(
          and(
            eq(candidateProfiles.userId, userId),
            eq(candidateProfiles.id, fallbackRows[0].id),
          ),
        );
    }
  }
  return true;
}
