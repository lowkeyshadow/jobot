import type { JobRow } from "../db/schema";
import { parseJobIntelligence, NON_TECHNICAL_JOB_TAGS, type JobIntelligence } from "../db/queries";
import type { FeedbackProfileAdjustments } from "./feedback";
import { evaluateJobGeoEligibility } from "./geo";
import type { UserInterests } from "./interests";
import {
  evaluateSkillCoverage,
  normalizeSkill,
  type AdjacentSkill,
} from "./skillGraph";
import type {
  ExperienceLevel,
  Region,
  RoleCategory,
  WorkMode,
} from "./validation";

export type SkillLevel = "beginner" | "familiar" | "intermediate" | "advanced";

export interface CandidateSkill {
  name: string;
  level: SkillLevel;
  years?: number;
}

export interface CandidateProject {
  name: string;
  summary: string;
  tech: string[];
  url?: string;
}

export interface CandidateExperience {
  role: string;
  company: string;
  duration: string;
  summary: string;
  type: "internship" | "fulltime" | "freelance";
}

export interface CandidateProfile {
  id: string;
  name: string;
  isDefault: boolean;
  targetTitles: string[];
  roles: RoleCategory[];
  workModes: WorkMode[];
  regions: Region[];
  preferredLocations: string[];
  experienceLevels: ExperienceLevel[];
  yearsExperience: number;
  educationLevel: string;
  degree: string;
  graduationYear: number | null;
  skills: CandidateSkill[];
  learningSkills: string[];
  excludedSkills: string[];
  projects: CandidateProject[];
  experience: CandidateExperience[];
  links: Record<string, string>;
  resumeText: string;
  salaryMin: number | null;
  salaryCurrency: string;
  salaryOnly: boolean;
  workAuth: Record<string, unknown>;
  companies: string[];
  completeness: number;
}

export type EligibilityStatus = "eligible" | "stretch" | "uncertain" | "ineligible";

export interface FeedbackAdjustment {
  jobId?: string;
  signal:
    | "like"
    | "dislike"
    | "applied"
    | "hidden"
    | "saved"
    | "not_interested"
    | string;
  weight?: number;
}

export interface ScoreJobOptions {
  now?: number;
  feedback?: FeedbackAdjustment | null;
  feedbackAdjustments?: FeedbackProfileAdjustments | null;
  requiredSkills?: readonly string[];
  optionalSkills?: readonly string[];
  sourceReliability?: number;
}

export interface JobMatchScore {
  overallMatch: number;
  skillsMatch: number;
  experienceMatch: number;
  locationMatch: number;
  eligibilityStatus: EligibilityStatus;
  geoEligibility: "eligible" | "ineligible" | "uncertain";
  matchedSkills: string[];
  adjacentSkills: AdjacentSkill[];
  missingRequiredSkills: string[];
  missingOptionalSkills: string[];
  learnableMissingSkills: string[];
  missingRequirements: string[];
  reasons: string[];
  rankingScore: number;
  learningAlignedSkills: string[];
  eligibilityReason: string;
  scoreBreakdown: SkillScoreBreakdown;
  components: {
    roleScore: number;
    skillsScore: number;
    experienceScore: number;
    locationScore: number;
    workModeScore: number;
    freshnessScore: number;
    penalties: number;
    finalScore: number;
  };
}

export interface SkillScoreComponentBreakdown {
  points: number;
  maxPoints: number;
}

export interface SkillScoreBreakdown {
  role: SkillScoreComponentBreakdown;
  skills: SkillScoreComponentBreakdown;
  experience: SkillScoreComponentBreakdown;
  location: SkillScoreComponentBreakdown;
  workMode: SkillScoreComponentBreakdown;
  freshness: SkillScoreComponentBreakdown;
  penalties: SkillScoreComponentBreakdown;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const SENIOR_TITLE_PATTERN =
  /\b(senior|sr\.?|staff|principal|lead|architect|manager|head|director|vp|vice\s+president|chief|general counsel|counsel)\b/i;
const ENTRY_TITLE_PATTERN =
  /\b(intern|internship|junior|jr\.?|entry|graduate|fresher)\b|\bassociate\s+(?:software|backend|frontend|fullstack|data|ml)\s+(?:engineer|developer)\b|\bassociate\s+product\s+manager\b/i;
const NON_TECHNICAL_TITLE_PATTERN =
  /\b(counsel|general counsel|attorney|lawyer|paralegal|marketing|influencer|social media|sales|bdr|sdr|business development|account executive|account manager|operations|expansion|collections|finance|accounting|bookkeeper|hr|human resources|recruiter|recruitment|talent acquisition|support analyst|customer support|client support|technical support|office assistant|executive assistant|administrative assistant|secretary|designer|graphic designer|product designer|ux|ui|consulting|consultant|advisor|strategist|deployment strategist|finops|economics|policy|compliance|investigations|veeva|pharmacovigilance|analyst|associate)\b/i;
const MANAGEMENT_OR_NON_IC_TITLE_PATTERN =
  /\b(engineering\s+manager|product\s+manager|program\s+manager|project\s+manager|manager|director|vp|vice\s+president|head\s+of|recruiter|talent\s+acquisition|sales|account\s+executive|chief|cto|ceo|founder|counsel|general counsel|attorney|lawyer)\b/i;
const IC_ENGINEERING_ROLES = new Set<RoleCategory>([
  "backend",
  "frontend",
  "fullstack",
  "swe",
  "mobile",
  "devops",
  "ai_ml",
  "security",
  "data",
]);
const SWE_RELATED_ROLES = new Set<RoleCategory>([
  "backend",
  "frontend",
  "fullstack",
]);

export function isManagementOrNonIcTitle(title: string): boolean {
  return MANAGEMENT_OR_NON_IC_TITLE_PATTERN.test(title);
}

export function isIcEngineeringProfile(profile: CandidateProfile): boolean {
  const titles = profile.targetTitles
    .map((title) => title.trim())
    .filter(Boolean);
  if (titles.length > 0) {
    const allIc = titles.every(
      (title) => !MANAGEMENT_OR_NON_IC_TITLE_PATTERN.test(title),
    );
    if (!allIc) {
      return false;
    }
    if (profile.roles.length > 0) {
      return profile.roles.every((role) => IC_ENGINEERING_ROLES.has(role));
    }
    return titles.some((title) =>
      /\b(engineer|developer|programmer|scientist|analyst|architect|sde|swe)\b/i.test(
        title,
      ),
    );
  }
  return (
    profile.roles.length > 0 &&
    profile.roles.every((role) => IC_ENGINEERING_ROLES.has(role))
  );
}

const ROLE_LABELS: Record<RoleCategory, string> = {
  backend: "Backend Developer",
  frontend: "Frontend Developer",
  fullstack: "Full Stack Developer",
  swe: "Software Engineer",
  mobile: "Mobile Developer",
  devops: "DevOps Engineer",
  ai_ml: "AI/ML Engineer",
  security: "Security Engineer",
  data: "Data Engineer",
  product: "Product Manager",
  uncertain: "Uncertain",
  other: "Software Engineer",
};

const SOURCE_RELIABILITY: Record<string, number> = {
  greenhouse: 0.9,
  lever: 0.9,
  ashby: 0.9,
  smartrecruiters: 0.88,
  workable: 0.85,
  rippling: 0.85,
  recruitee: 0.82,
  simplify_newgrad: 0.85,
  simplify_internships: 0.85,
  speedyapply: 0.8,
  yc: 0.75,
  hn: 0.7,
  arbeitnow: 0.65,
  jobicy: 0.65,
  remoteok: 0.65,
  wwr: 0.65,
  remotive: 0.65,
  himalayas: 0.68,
  workingnomads: 0.62,
  vanshb: 0.72,
  cryptocurrencyjobs: 0.6,
  cryptojobslist: 0.6,
  japandev: 0.75,
  web3career: 0.65,
};

const COMPLETENESS_WEIGHTS = {
  targetTitles: 8,
  roles: 6,
  workModes: 4,
  regions: 4,
  preferredLocations: 4,
  experienceLevels: 6,
  yearsExperience: 6,
  educationLevel: 4,
  degree: 4,
  graduationYear: 2,
  skills: 16,
  projects: 10,
  experience: 8,
  links: 4,
  resumeText: 6,
  salaryMin: 4,
  workAuth: 2,
  companies: 2,
};

function hasText(value: string | null | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function hasLinks(links: Record<string, string>): boolean {
  return Object.values(links).some((value) => hasText(value));
}

export function computeProfileCompleteness(profile: CandidateProfile): number {
  const weights = COMPLETENESS_WEIGHTS;
  let points = 0;

  if (profile.targetTitles.length > 0) points += weights.targetTitles;
  if (profile.roles.length > 0) points += weights.roles;
  if (profile.workModes.length > 0) points += weights.workModes;
  if (profile.regions.length > 0) points += weights.regions;
  if (profile.preferredLocations.length > 0) points += weights.preferredLocations;
  if (profile.experienceLevels.length > 0) points += weights.experienceLevels;
  if (profile.yearsExperience > 0 || profile.experience.length > 0) {
    points += weights.yearsExperience;
  }
  if (hasText(profile.educationLevel)) points += weights.educationLevel;
  if (hasText(profile.degree)) points += weights.degree;
  if (profile.graduationYear != null) points += weights.graduationYear;
  if (profile.skills.length > 0) points += weights.skills;
  if (profile.projects.length > 0) points += weights.projects;
  if (profile.experience.length > 0) points += weights.experience;
  if (hasLinks(profile.links)) points += weights.links;
  if (profile.resumeText.trim().length > 20) points += weights.resumeText;
  if (profile.salaryMin != null) points += weights.salaryMin;
  if (Object.keys(profile.workAuth).length > 0) points += weights.workAuth;
  if (profile.companies.length > 0) points += weights.companies;

  return Math.max(0, Math.min(100, Math.round(points)));
}

export function profileFromInterests(interests: UserInterests): CandidateProfile {
  const profile: CandidateProfile = {
    id: "default",
    name: "Default Profile",
    isDefault: true,
    targetTitles: interests.roles.map((role) => ROLE_LABELS[role]),
    roles: [...interests.roles],
    workModes: [...interests.workModes],
    regions: [...interests.regions],
    preferredLocations: [],
    experienceLevels: [...interests.experienceLevels],
    yearsExperience: 0,
    educationLevel: "bachelors",
    degree: "",
    graduationYear: null,
    skills: interests.skills.map((name) => {
      const normalized = normalizeSkill(name);
      const level =
        interests.skillProficiencies?.[normalized] ??
        interests.skillProficiencies?.[name.toLowerCase()] ??
        "intermediate";
      return {
        name,
        level,
      };
    }),
    learningSkills: [...(interests.learningSkills ?? [])],
    excludedSkills: [...interests.excludedSkills],
    projects: [],
    experience: [],
    links: {},
    resumeText: "",
    salaryMin: null,
    salaryCurrency: "USD",
    salaryOnly: interests.salaryOnly,
    workAuth: {},
    companies: [...interests.companies],
    completeness: 0,
  };
  profile.completeness = computeProfileCompleteness(profile);
  return profile;
}

function clamp(value: number, min = 0, max = 100): number {
  return Math.max(min, Math.min(max, value));
}

function parseJobTags(tagsJson: string): string[] {
  try {
    const parsed: unknown = JSON.parse(tagsJson || "[]");
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .filter((entry): entry is string => typeof entry === "string")
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean);
  } catch {
    return [];
  }
}

function jobHasSalary(job: JobRow): boolean {
  return job.salaryMin != null || job.salaryMax != null;
}

export function candidateIsEarlyCareer(profile: CandidateProfile): boolean {
  if (
    profile.experienceLevels.some(
      (level) =>
        level === "internship" || level === "fresher" || level === "entry",
    )
  ) {
    return true;
  }
  const hasFulltime = profile.experience.some(
    (entry) => entry.type === "fulltime" || entry.type === "freelance",
  );
  const hasInternship = profile.experience.some(
    (entry) => entry.type === "internship",
  );
  if (hasInternship && !hasFulltime) {
    return true;
  }
  return profile.yearsExperience < 1 && !hasFulltime;
}

function levelStrength(level: SkillLevel): number {
  if (level === "advanced") return 1;
  if (level === "intermediate") return 0.85;
  if (level === "familiar") return 0.65;
  return 0.45;
}

function formatSkillList(skills: readonly string[]): string {
  return skills
    .slice(0, 4)
    .map((skill) => skill.charAt(0).toUpperCase() + skill.slice(1))
    .join("/");
}

function scoreSkills(
  jobTags: readonly string[],
  requiredSkills: readonly string[],
  optionalSkills: readonly string[],
  profile: CandidateProfile,
): {
  score: number;
  coverage: ReturnType<typeof evaluateSkillCoverage>;
  learningAlignedSkills: string[];
} {
  const coverage = evaluateSkillCoverage(
    profile.skills.map((skill) => skill.name),
    requiredSkills,
    optionalSkills,
    jobTags,
  );

  const levelBySkill = new Map<string, SkillLevel>();
  for (const skill of profile.skills) {
    const normalized = normalizeSkill(skill.name);
    if (normalized) {
      levelBySkill.set(normalized, skill.level);
    }
  }

  const requiredSet = new Set(requiredSkills.map(normalizeSkill).filter(Boolean));
  const optionalSet = new Set(optionalSkills.map(normalizeSkill).filter(Boolean));
  const normalizedTags = jobTags.map(normalizeSkill).filter(Boolean);
  const matchedSet = new Set(coverage.matchedSkills);
  const adjacentByTarget = new Map(
    coverage.adjacentSkills.map((entry) => [entry.skill, entry]),
  );

  const jobTargetSet = new Set<string>([
    ...requiredSet,
    ...optionalSet,
    ...normalizedTags,
  ]);
  const learningAlignedSkills: string[] = [];
  for (const rawLearning of profile.learningSkills ?? []) {
    const normalized = normalizeSkill(rawLearning);
    if (
      normalized &&
      jobTargetSet.has(normalized) &&
      !matchedSet.has(normalized) &&
      !learningAlignedSkills.includes(normalized)
    ) {
      learningAlignedSkills.push(normalized);
    }
  }

  const scoreTarget = (target: string, weight: number): number => {
    if (matchedSet.has(target)) {
      const level = levelBySkill.get(target) ?? "intermediate";
      return weight * levelStrength(level);
    }
    const adjacent = adjacentByTarget.get(target);
    if (adjacent) {
      return weight * adjacent.strength * 0.3;
    }
    return 0;
  };

  let score: number;
  if (profile.skills.length === 0) {
    score = 0;
  } else if (requiredSet.size > 0) {
    let requiredTotal = 0;
    let requiredGained = 0;
    for (const target of requiredSet) {
      requiredTotal += 1;
      requiredGained += scoreTarget(target, 1);
    }

    const extraTags = normalizedTags.filter(
      (tag) => !requiredSet.has(tag) && !optionalSet.has(tag),
    );
    const optionalOnly = Array.from(optionalSet).filter(
      (skill) => !requiredSet.has(skill),
    );
    let optionalTotal = 0;
    let optionalGained = 0;
    for (const target of optionalOnly) {
      optionalTotal += 1;
      optionalGained += scoreTarget(target, 1);
    }
    for (const target of new Set(extraTags)) {
      optionalTotal += 0.4;
      optionalGained += scoreTarget(target, 0.4);
    }

    const requiredRatio = requiredTotal > 0 ? requiredGained / requiredTotal : 0;
    if (optionalTotal > 0) {
      const optionalRatio = optionalGained / optionalTotal;
      score = clamp((requiredRatio * 0.8 + optionalRatio * 0.2) * 100);
    } else {
      score = clamp(requiredRatio * 100);
    }
  } else {
    const targetWeights = new Map<string, number>();
    for (const skill of normalizedTags) {
      targetWeights.set(skill, Math.max(targetWeights.get(skill) ?? 0, 0.5));
    }
    for (const skill of optionalSet) {
      targetWeights.set(skill, Math.max(targetWeights.get(skill) ?? 0, 1));
    }

    let totalWeight = 0;
    let gained = 0;
    for (const [target, weight] of targetWeights) {
      totalWeight += weight;
      gained += scoreTarget(target, weight);
    }
    score = totalWeight === 0 ? 20 : clamp((gained / totalWeight) * 100);
  }

  return { score: Math.round(score), coverage, learningAlignedSkills };
}

const EXPERIENCE_LEVEL_YEARS: Record<ExperienceLevel, number | null> = {
  internship: 0,
  fresher: 0,
  entry: 1,
  junior_mid: 2,
  mid: 3.5,
  senior: 5.5,
  unspecified: null,
};

function experienceLevelAlignment(
  jobLevel: ExperienceLevel,
  candidateYears: number,
): number | null {
  const targetYears = EXPERIENCE_LEVEL_YEARS[jobLevel];
  if (targetYears == null) {
    return null;
  }
  const gap = targetYears - candidateYears;
  if (gap <= 0) {
    return Math.round(clamp(100 - Math.abs(gap) * 6, 40, 100));
  }
  return Math.round(clamp(100 - gap * 20, 15, 100));
}

function scoreExperience(
  job: JobRow,
  profile: CandidateProfile,
  earlyCareer: boolean,
  yearsMin: number | null,
  yearsMax: number | null,
): number {
  let score = 70;

  if (yearsMin != null) {
    if (profile.yearsExperience >= yearsMin) {
      score += 20;
    } else {
      const ratio = profile.yearsExperience / Math.max(yearsMin, 1);
      score += 20 * ratio;
      score -= Math.min(20, (yearsMin - profile.yearsExperience) * 4);
    }
  }
  if (yearsMax != null && profile.yearsExperience > yearsMax + 2) {
    score -= 10;
  }

  const jobLevel = job.experienceLevel as ExperienceLevel;
  const alignment = experienceLevelAlignment(
    jobLevel,
    profile.yearsExperience,
  );
  const isEarlyLevel =
    jobLevel === "internship" || jobLevel === "fresher" || jobLevel === "entry";

  if (alignment != null && isEarlyLevel) {
    return Math.round(clamp(alignment));
  }

  if (alignment != null) {
    score = Math.round(score * 0.4 + alignment * 0.6);
  } else if (profile.experienceLevels.includes(jobLevel)) {
    score += 15;
  }

  if (SENIOR_TITLE_PATTERN.test(job.title) && earlyCareer) {
    score -= 15;
  }
  if (ENTRY_TITLE_PATTERN.test(job.title) && earlyCareer) {
    score += 8;
  }

  const internshipCount = profile.experience.filter(
    (entry) => entry.type === "internship",
  ).length;
  score += Math.min(8, internshipCount * 4);

  return Math.round(clamp(score));
}

function scoreLocation(job: JobRow, profile: CandidateProfile): number {
  let score = 50;
  const modes = profile.workModes;
  const regions = profile.regions;
  const jobLocation = job.location.toLowerCase();

  if (modes.length > 0) {
    if (modes.includes(job.workMode as WorkMode)) {
      score += 20;
    } else if (job.workMode === "remote") {
      score += 8;
    } else {
      score -= 15;
    }
  } else if (job.workMode === "remote" || job.workMode === "hybrid") {
    score += 10;
  }

  if (regions.length > 0) {
    if (regions.includes(job.region as Region)) {
      score += 20;
    } else if (job.region === "global") {
      score += 10;
    } else {
      score -= 20;
    }
  } else if (job.region === "global") {
    score += 8;
  }

  if (profile.preferredLocations.length > 0) {
    const matched = profile.preferredLocations.some((location) => {
      const needle = location.trim().toLowerCase();
      return needle.length > 0 && jobLocation.includes(needle);
    });
    if (matched) {
      score += 20;
    } else if (job.workMode === "remote") {
      score += 6;
    } else if (job.workMode === "onsite") {
      score -= 20;
    }
  }

  return Math.round(clamp(score));
}

function computeRecency(postedAt: string, now: number): number {
  const postedMs = Date.parse(postedAt);
  if (!Number.isFinite(postedMs)) {
    return 4;
  }
  const days = Math.max(0, (now - postedMs) / DAY_MS);
  return 8 * Math.exp(-days / 14);
}

function feedbackDelta(feedback: FeedbackAdjustment | null | undefined, jobId: string): number {
  if (!feedback) {
    return 0;
  }
  if (feedback.jobId && feedback.jobId !== jobId) {
    return 0;
  }
  const baseWeight = feedback.weight ?? 1;
  const signal = feedback.signal.toLowerCase();
  let delta = 0;
  if (signal === "applied") delta = 6;
  else if (signal === "like" || signal === "saved") delta = 4;
  else if (signal === "dislike" || signal === "hidden" || signal === "not_interested") {
    delta = -8;
  }
  return delta * baseWeight;
}

function resolveSourceReliability(job: JobRow, override?: number): number {
  if (typeof override === "number" && Number.isFinite(override)) {
    return Math.max(0, Math.min(1, override));
  }
  return SOURCE_RELIABILITY[job.source] ?? 0.5;
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  return null;
}

function feedbackMatchDelta(
  adjustments: FeedbackProfileAdjustments | null | undefined,
  job: JobRow,
  jobTags: readonly string[],
): { delta: number; notes: string[] } {
  if (!adjustments) {
    return { delta: 0, notes: [] };
  }
  let delta = 0;
  const notes: string[] = [];

  const specific = adjustments.perJobFeedback[job.id];
  if (specific) {
    if (specific === "relevant") {
      delta += 6;
      notes.push("Feedback: marked relevant");
    } else {
      const penalty: Record<string, number> = {
        not_relevant: -12,
        not_interested: -15,
        wrong_tech: -12,
        wrong_location: -8,
        too_experienced: -6,
        too_junior: -6,
        already_applied: -8,
      };
      const value = penalty[specific] ?? -6;
      delta += value;
      notes.push(`Feedback: previously marked ${specific.replace(/_/g, " ")}`);
    }
  }

  const normalizedTags = jobTags.map(normalizeSkill).filter(Boolean);
  const tagSet = new Set(normalizedTags);
  const penalizedHits = adjustments.penalizedTags
    .map(normalizeSkill)
    .filter((tag) => tag && tagSet.has(tag));
  if (penalizedHits.length > 0) {
    const penalty = Math.min(12, penalizedHits.length * 6);
    delta -= penalty;
    notes.push(`Feedback: penalized tags (${penalizedHits.join(", ")})`);
  }
  const boostedHits = adjustments.boostedTags
    .map(normalizeSkill)
    .filter((tag) => tag && tagSet.has(tag));
  if (boostedHits.length > 0) {
    const bonus = Math.min(6, boostedHits.length * 3);
    delta += bonus;
    notes.push(`Feedback: boosted tags (${boostedHits.join(", ")})`);
  }

  const company = (job.company || "").trim().toLowerCase();
  const companySlug = (job.companySlug || "").trim().toLowerCase();
  if (
    company &&
    adjustments.penalizedCompanies.some(
      (entry) =>
        entry === company || (companySlug && entry === companySlug),
    )
  ) {
    delta -= 8;
    notes.push(`Feedback: company muted (${job.company})`);
  }

  return { delta, notes };
}

function areRolesRelated(a: RoleCategory, b: RoleCategory): boolean {
  if (a === b) {
    return true;
  }
  return (
    (SWE_RELATED_ROLES.has(a) && SWE_RELATED_ROLES.has(b)) ||
    (a === "fullstack" && (b === "frontend" || b === "backend")) ||
    (b === "fullstack" && (a === "frontend" || a === "backend"))
  );
}

export function isNonTechnicalTitle(title: string): boolean {
  return NON_TECHNICAL_TITLE_PATTERN.test(title);
}

export function isSeniorJobTitle(title: string): boolean {
  return SENIOR_TITLE_PATTERN.test(title);
}

export function isNonTechnicalFunctionalArea(area: string): boolean {
  const a = area.trim().toLowerCase();
  if (!a) {
    return false;
  }
  const keywords = [
    "legal",
    "counsel",
    "attorney",
    "lawyer",
    "paralegal",
    "general counsel",
    "marketing",
    "influencer",
    "social media",
    "communications",
    "public relations",
    "sales",
    "bdr",
    "sdr",
    "business development",
    "account executive",
    "account manager",
    "operations",
    "expansion",
    "collections",
    "business operations",
    "finance",
    "accounting",
    "bookkeeping",
    "financial",
    "hr",
    "human resources",
    "recruiter",
    "recruitment",
    "talent acquisition",
    "support",
    "customer support",
    "customer success",
    "help desk",
    "office assistant",
    "executive assistant",
    "administrative",
    "secretary",
    "designer",
    "graphic design",
    "ux",
    "ui",
    "product design",
  ];
  return keywords.some((kw) => a.includes(kw));
}

export interface JobGeoClassification {
  restrictedTo: "us" | "eu" | "india" | null;
  isRemoteUnknown: boolean;
  eligibleCountries: string[];
}

const US_ONLY_PATTERNS = [
  /\bus only\b/i,
  /\bunited states only\b/i,
  /\bmust be located in the us\b/i,
  /\bus work authorization\b/i,
  /\bauthorized to work in the us\b/i,
  /\bw-?2\b/i,
  /\bw2\b/i,
];
const EU_ONLY_PATTERNS = [
  /\beu only\b/i,
  /\beurope only\b/i,
  /\bmust be located in the eu\b/i,
];

export function classifyJobGeo(
  job: JobRow,
  intelligence: JobIntelligence,
): JobGeoClassification {
  const raw = intelligence.raw;
  let geoScope = "";
  if (typeof raw.geoScope === "string") {
    geoScope = raw.geoScope.trim().toLowerCase();
  }
  const eligibleCountries: string[] = [];
  if (Array.isArray(raw.eligibleCountries)) {
    for (const entry of raw.eligibleCountries) {
      if (typeof entry === "string" && entry.trim()) {
        eligibleCountries.push(entry.trim().toLowerCase());
      }
    }
  }
  const hasUs = eligibleCountries.includes("us");
  const hasEu = eligibleCountries.some(
    (c) => c === "eu" || c === "europe",
  );
  const hasIndia = eligibleCountries.includes("in");
  const text = `${job.location} ${job.descriptionSnippet}`.toLowerCase();
  const usOnly =
    geoScope === "us_only" ||
    geoScope === "remote_us_only" ||
    hasUs ||
    US_ONLY_PATTERNS.some((pattern) => pattern.test(text));
  const euOnly =
    geoScope === "eu_only" ||
    geoScope === "remote_eu_only" ||
    hasEu ||
    EU_ONLY_PATTERNS.some((pattern) => pattern.test(text));
  const indiaOnly =
    geoScope === "india_only" ||
    geoScope === "remote_india" ||
    geoScope === "india" ||
    hasIndia;
  const worldwide =
    geoScope === "remote_worldwide" ||
    geoScope === "worldwide" ||
    eligibleCountries.includes("worldwide") ||
    eligibleCountries.includes("global");

  let restrictedTo: "us" | "eu" | "india" | null = null;
  if (usOnly && !hasEu && !hasIndia) {
    restrictedTo = "us";
  } else if (euOnly && !hasUs && !hasIndia) {
    restrictedTo = "eu";
  } else if (indiaOnly && !hasUs && !hasEu) {
    restrictedTo = "india";
  }
  const hasOnlyUnknownCountry =
    eligibleCountries.length === 0 ||
    (eligibleCountries.length === 1 && eligibleCountries[0] === "unknown");
  const isRemoteUnknown =
    geoScope === "remote_unknown" ||
    (geoScope === "global" && !worldwide && hasOnlyUnknownCountry) ||
    (job.workMode === "remote" &&
      job.region === "global" &&
      !worldwide &&
      restrictedTo === null &&
      hasOnlyUnknownCountry);

  return { restrictedTo, isRemoteUnknown, eligibleCountries };
}

export function scoreJobForCandidate(
  job: JobRow,
  profile: CandidateProfile,
  options: ScoreJobOptions = {},
): JobMatchScore {
  const now = options.now ?? Date.now();
  const earlyCareer = candidateIsEarlyCareer(profile);
  const intelligence = parseJobIntelligence(job);
  const jobTags = parseJobTags(job.tagsJson);

  const requiredSkills = (
    options.requiredSkills ?? intelligence.requiredSkills
  )
    .map(normalizeSkill)
    .filter((skill) => Boolean(skill) && !NON_TECHNICAL_JOB_TAGS.has(skill));
  const optionalSkills = (
    options.optionalSkills ?? intelligence.optionalSkills
  )
    .map(normalizeSkill)
    .filter((skill) => Boolean(skill) && !NON_TECHNICAL_JOB_TAGS.has(skill));

  const yearsMin =
    numberOrNull(job.yearsMin) ??
    numberOrNull(intelligence.raw.yearsMin) ??
    numberOrNull(intelligence.raw.years_min);
  const yearsMax =
    numberOrNull(job.yearsMax) ??
    numberOrNull(intelligence.raw.yearsMax) ??
    numberOrNull(intelligence.raw.years_max);

  const {
    score: skillsMatch,
    coverage,
    learningAlignedSkills,
  } = scoreSkills(
    jobTags,
    requiredSkills,
    optionalSkills,
    profile,
  );
  let experienceMatch = scoreExperience(
    job,
    profile,
    earlyCareer,
    yearsMin,
    yearsMax,
  );
  const feedbackAdjustments = options.feedbackAdjustments ?? null;
  const experienceBias = feedbackAdjustments?.experienceBias ?? 0;
  if (experienceBias !== 0) {
    const isEntryLevel =
      job.experienceLevel === "internship" ||
      job.experienceLevel === "fresher" ||
      job.experienceLevel === "entry";
    const isSeniorLevel =
      job.experienceLevel === "senior" || SENIOR_TITLE_PATTERN.test(job.title);
    if (experienceBias > 0 && isSeniorLevel) {
      experienceMatch = Math.round(clamp(experienceMatch + Math.min(8, experienceBias * 3)));
    } else if (experienceBias > 0 && isEntryLevel) {
      experienceMatch = Math.round(clamp(experienceMatch - Math.min(8, experienceBias * 3)));
    } else if (experienceBias < 0 && isEntryLevel) {
      experienceMatch = Math.round(clamp(experienceMatch + Math.min(8, -experienceBias * 3)));
    } else if (experienceBias < 0 && isSeniorLevel) {
      experienceMatch = Math.round(clamp(experienceMatch - Math.min(8, -experienceBias * 3)));
    }
  }
  const locationMatch = scoreLocation(job, profile);

  let candidateCountry: "IN" | "US" | undefined;
  if (profile.regions.includes("india")) {
    candidateCountry = "IN";
  } else if (profile.regions.length === 1 && profile.regions[0] === "us") {
    candidateCountry = "US";
  }
  const geoResult = evaluateJobGeoEligibility(
    {
      region: job.region,
      location: job.location,
      title: job.title,
      descriptionSnippet: job.descriptionSnippet,
      descriptionHtml: job.descriptionHtml,
      tags: jobTags,
      tagsText: job.tagsText,
      intelligenceJson: job.intelligenceJson,
      workMode: job.workMode,
    },
    {
      regions: profile.regions,
      workModes: profile.workModes,
      ...(candidateCountry ? { country: candidateCountry } : {}),
      geoMode: "include_uncertain",
    },
  );
  const icEngineering = isIcEngineeringProfile(profile);
  const functionalArea =
    typeof intelligence.raw.functionalArea === "string"
      ? intelligence.raw.functionalArea
      : "";
  const nonTechnicalIc =
    icEngineering &&
    (isNonTechnicalTitle(job.title) ||
      isNonTechnicalFunctionalArea(functionalArea));

  // If job.region is explicitly "india" and candidate targets India, treat as eligible unless explicitly excluded.
  let geoEligibility: "eligible" | "ineligible" | "uncertain" =
    geoResult.eligibilityStatus;
  let eligibilityReason = geoResult.eligibilityReason;
  const explicitlyExcludedCandidate =
    candidateCountry != null &&
    intelligence.raw &&
    Array.isArray(intelligence.raw.excludedCountries) &&
    intelligence.raw.excludedCountries.some(
      (c) => typeof c === "string" && c.trim().toUpperCase() === candidateCountry,
    );
  if (explicitlyExcludedCandidate) {
    geoEligibility = "ineligible";
    eligibilityReason = `Excluded country (${candidateCountry})`;
  } else if (
    geoEligibility === "uncertain" &&
    job.region === "india" &&
    profile.regions.includes("india") &&
    !geoResult.geoScope &&
    geoResult.geoReason !== "bare remote/global without explicit worldwide or India confirmation"
  ) {
    geoEligibility = "eligible";
    eligibilityReason = "India-eligible";
  }

  let adjustedLocationMatch = locationMatch;
  if (geoEligibility === "ineligible") {
    adjustedLocationMatch = Math.min(adjustedLocationMatch, 15);
  } else if (geoEligibility === "uncertain") {
    adjustedLocationMatch = Math.min(adjustedLocationMatch, 60);
  }

  const missingRequirements: string[] = [];
  const reasons: string[] = [];
  let ineligible = false;
  let stretch = false;
  let ineligibleCap = 45;

  const excludedNormalized = new Set(
    profile.excludedSkills.map(normalizeSkill).filter(Boolean),
  );
  const jobSkillSet = new Set(
    [...jobTags, ...requiredSkills, ...optionalSkills]
      .map(normalizeSkill)
      .filter(Boolean),
  );
  const excludedHits = Array.from(excludedNormalized).filter((skill) =>
    jobSkillSet.has(skill),
  );
  if (excludedHits.length > 0) {
    ineligible = true;
    missingRequirements.push(`Excluded skill present: ${excludedHits.join(", ")}`);
    reasons.push(`Excluded skill: ${excludedHits.join(", ")}`);
  }

  if (yearsMin != null && profile.yearsExperience < yearsMin) {
    const shortfall = yearsMin - profile.yearsExperience;
    missingRequirements.push(
      `${yearsMin}+ years required (candidate has ${profile.yearsExperience})`,
    );
    if (yearsMin >= 5) {
      ineligible = true;
      reasons.push(`Hard requirement unmet: ${yearsMin}+ years experience`);
    } else if (shortfall > 0) {
      stretch = true;
      reasons.push(`Stretch: ${yearsMin}+ years preferred, candidate has ${profile.yearsExperience}`);
    }
  } else if (yearsMin != null && profile.yearsExperience >= yearsMin) {
    reasons.push(`Experience meets ${yearsMin}+ year requirement`);
  }

  if (yearsMin != null && yearsMin >= 5 && earlyCareer) {
    ineligible = true;
    if (
      !missingRequirements.some((item) =>
        item.includes(`${yearsMin}+ years`),
      )
    ) {
      missingRequirements.push(
        `${yearsMin}+ years required (candidate has ${profile.yearsExperience})`,
      );
    }
    if (
      !reasons.some((reason) =>
        reason.includes(`Hard requirement unmet: ${yearsMin}+ years`),
      )
    ) {
      reasons.push(`Hard requirement unmet: ${yearsMin}+ years experience`);
    }
  }

  if (
    (job.experienceLevel === "senior" || SENIOR_TITLE_PATTERN.test(job.title)) &&
    earlyCareer
  ) {
    if (yearsMin != null && yearsMin >= 5) {
      ineligible = true;
    }
    stretch = true;
    missingRequirements.push("Senior-level role vs early-career profile");
    reasons.push("Stretch: senior-level role for early-career profile");
  }
  if (
    (job.experienceLevel === "internship" ||
      job.experienceLevel === "fresher" ||
      job.experienceLevel === "entry") &&
    earlyCareer
  ) {
    reasons.push(`Early-career friendly role (${job.experienceLevel})`);
  }

  if (yearsMax != null && profile.yearsExperience > yearsMax + 2) {
    stretch = true;
    reasons.push(`Stretch: over qualified (max ${yearsMax} years)`);
  }

  if (profile.salaryOnly && !jobHasSalary(job)) {
    stretch = true;
    missingRequirements.push("Salary not disclosed");
    reasons.push("Stretch: salary not disclosed but profile requires salary");
  }

  if (
    profile.roles.length > 0 &&
    !profile.roles.includes(job.roleCategory as RoleCategory)
  ) {
    const related = profile.roles.some((role) =>
      areRolesRelated(role, job.roleCategory as RoleCategory),
    );
    if (!related) {
      stretch = true;
      reasons.push(`Role differs from target roles (${job.roleCategory})`);
    }
  }

  const jobTitle = `${job.title} ${job.roleCategory === "product" ? "Product Manager" : ""}`;
  if (isIcEngineeringProfile(profile) && isManagementOrNonIcTitle(jobTitle)) {
    ineligible = true;
    missingRequirements.push("Management or non-IC role for IC engineering profile");
    reasons.push(
      `Not a fit: ${job.title} is a management/non-IC role for an IC engineering profile`,
    );
  }
  if (nonTechnicalIc) {
    ineligible = true;
    ineligibleCap = Math.min(ineligibleCap, 25);
    missingRequirements.push("Non-technical role for IC engineering profile");
    reasons.push(
      `Not a fit: ${job.title} is a non-technical role for an IC engineering profile`,
    );
  }
  if (geoEligibility === "ineligible") {
    ineligible = true;
    ineligibleCap = Math.min(ineligibleCap, 35);
    missingRequirements.push(`Geographic restriction: ${eligibilityReason}`);
    reasons.push(`Geographic restriction: ${eligibilityReason}`);
  } else if (geoEligibility === "uncertain") {
    if (!ineligible && !stretch) {
      reasons.push("Geographic eligibility unconfirmed");
    }
  }

  let eligibilityStatus: EligibilityStatus;
  if (ineligible) {
    eligibilityStatus = "ineligible";
  } else if (stretch) {
    eligibilityStatus = "stretch";
  } else if (geoEligibility === "uncertain") {
    eligibilityStatus = "uncertain";
  } else {
    eligibilityStatus = "eligible";
  }

  if (coverage.matchedSkills.length >= 2) {
    const visible = coverage.matchedSkills.filter(
      (skill) => !optionalSkills.includes(skill) && !requiredSkills.includes(skill),
    );
    const highlight = visible.length >= 2 ? visible : coverage.matchedSkills;
    reasons.unshift(`Strong ${formatSkillList(highlight)} alignment`);
  } else if (coverage.matchedSkills.length === 1) {
    reasons.unshift(`Matched skill: ${coverage.matchedSkills[0]}`);
  }

  for (const adjacent of coverage.adjacentSkills) {
    if (
      requiredSkills.includes(adjacent.skill) ||
      optionalSkills.includes(adjacent.skill)
    ) {
      reasons.push(
        `Transferable (adjacent): ${adjacent.matchedVia} -> ${adjacent.skill}`,
      );
    }
  }

  if (learningAlignedSkills.length > 0) {
    reasons.push(`Learning goal match: ${learningAlignedSkills.join(", ")}`);
  }

  if (coverage.learnableMissingSkills.length > 0) {
    reasons.push(
      `Easily learnable: ${coverage.learnableMissingSkills.join(", ")}`,
    );
  }
  if (coverage.missingRequiredSkills.length > 0) {
    const missingList = coverage.missingRequiredSkills.join(", ");
    missingRequirements.push(`Missing required skills: ${missingList}`);
    reasons.push(`Missing required skills: ${missingList}`);
  }
  if (coverage.missingOptionalSkills.length > 0) {
    reasons.push(`Missing optional: ${coverage.missingOptionalSkills.join(", ")}`);
  }

  if (adjustedLocationMatch >= 80) {
    if (job.workMode === "remote" && job.region === "india") {
      reasons.push("Remote India compatible");
    } else {
      reasons.push(`Location compatible (${job.location})`);
    }
  } else if (adjustedLocationMatch < 45) {
    reasons.push(`Location mismatch (${job.location})`);
  }

  const feedback = feedbackMatchDelta(feedbackAdjustments, job, jobTags);
  if (feedback.notes.length > 0) {
    reasons.push(...feedback.notes);
  }

  let qualityPenalty = 0;
  const qualityScore =
    typeof job.qualityScore === "number" ? clamp(job.qualityScore) : 70;
  if (typeof job.qualityScore === "number" && job.qualityScore < 50) {
    qualityPenalty += 15;
    reasons.push("Quality warning: low job quality score");
  }
  const hasSuspiciousFee =
    intelligence.raw.suspicious_fee === true ||
    intelligence.raw.suspicious === true ||
    intelligence.qualitySignals.includes("suspicious_fee") ||
    intelligence.qualitySignals.includes("suspicious");
  if (hasSuspiciousFee) {
    qualityPenalty += 25;
    reasons.push("Quality warning: suspicious or fee-related listing");
  }
  if (!job.applyUrl || !/^https?:\/\//i.test(job.applyUrl.trim())) {
    qualityPenalty += 15;
    reasons.push("Quality warning: missing or invalid apply URL");
  }

  const roleScore =
    profile.roles.length > 0
      ? profile.roles.includes(job.roleCategory as RoleCategory)
        ? 100
        : profile.roles.some((role) =>
              areRolesRelated(role, job.roleCategory as RoleCategory),
            )
          ? 75
          : 40
      : 70;
  const workModeScore =
    profile.workModes.length > 0
      ? profile.workModes.includes(job.workMode as WorkMode)
        ? 100
        : job.workMode === "remote"
          ? 65
          : job.workMode === "unknown"
            ? 50
            : 30
      : job.workMode === "remote" || job.workMode === "hybrid"
        ? 80
        : 60;
  const freshnessScore = Math.round(clamp(computeRecency(job.postedAt, now) * 12.5));

  const rolePoints = Math.round((roleScore / 100) * 25);
  const skillsPoints = Math.round((skillsMatch / 100) * 30);
  const experiencePoints = Math.round((experienceMatch / 100) * 20);
  const locationPoints = Math.round((adjustedLocationMatch / 100) * 15);
  const workModePoints = Math.round((workModeScore / 100) * 5);
  const freshnessPoints = Math.round((freshnessScore / 100) * 5);
  const basePoints =
    rolePoints +
    skillsPoints +
    experiencePoints +
    locationPoints +
    workModePoints +
    freshnessPoints;

  let overallMatch = clamp(
    Math.round(basePoints + feedback.delta - qualityPenalty),
  );
  if (eligibilityStatus === "stretch") {
    overallMatch = Math.min(overallMatch, 75);
  } else if (eligibilityStatus === "ineligible") {
    overallMatch = Math.min(overallMatch, ineligibleCap);
  }
  overallMatch = Math.max(0, overallMatch);

  const penalties = Math.max(0, basePoints - overallMatch);
  const scoreBreakdown: SkillScoreBreakdown = {
    role: { points: rolePoints, maxPoints: 25 },
    skills: { points: skillsPoints, maxPoints: 30 },
    experience: { points: experiencePoints, maxPoints: 20 },
    location: { points: locationPoints, maxPoints: 15 },
    workMode: { points: workModePoints, maxPoints: 5 },
    freshness: { points: freshnessPoints, maxPoints: 5 },
    penalties: { points: penalties, maxPoints: 0 },
  };

  const reliability = resolveSourceReliability(job, options.sourceReliability);
  const eligibilityComponent =
    eligibilityStatus === "eligible"
      ? 12
      : eligibilityStatus === "stretch"
        ? 5
        : 0;
  const feedbackComponent = feedbackDelta(options.feedback, job.id) + feedback.delta;
  const rankingScore = Math.round(
    clamp(
      overallMatch * 0.45 +
        eligibilityComponent +
        computeRecency(job.postedAt, now) +
        (locationMatch / 100) * 8 +
        (experienceMatch / 100) * 8 +
        (qualityScore / 100) * 8 +
        reliability * 5 +
        feedbackComponent -
        qualityPenalty * 0.5,
    ),
  );

  return {
    overallMatch,
    skillsMatch,
    experienceMatch,
    locationMatch: adjustedLocationMatch,
    eligibilityStatus,
    geoEligibility,
    matchedSkills: coverage.matchedSkills,
    adjacentSkills: coverage.adjacentSkills,
    missingRequiredSkills: coverage.missingRequiredSkills,
    missingOptionalSkills: coverage.missingOptionalSkills,
    learnableMissingSkills: coverage.learnableMissingSkills,
    missingRequirements,
    reasons: Array.from(new Set(reasons)),
    rankingScore,
    learningAlignedSkills,
    eligibilityReason,
    scoreBreakdown,
    components: {
      roleScore,
      skillsScore: skillsMatch,
      experienceScore: experienceMatch,
      locationScore: adjustedLocationMatch,
      workModeScore,
      freshnessScore,
      penalties,
      finalScore: overallMatch,
    },
  };
}

export function buildDefaultCandidateProfile(
  overrides: Partial<CandidateProfile> = {},
): CandidateProfile {
  const base: CandidateProfile = {
    id: "default",
    name: "Default Profile",
    isDefault: true,
    targetTitles: [],
    roles: [],
    workModes: [],
    regions: [],
    preferredLocations: [],
    experienceLevels: [],
    yearsExperience: 0,
    educationLevel: "bachelors",
    degree: "",
    graduationYear: null,
    skills: [],
    learningSkills: [],
    excludedSkills: [],
    projects: [],
    experience: [],
    links: {},
    resumeText: "",
    salaryMin: null,
    salaryCurrency: "USD",
    salaryOnly: false,
    workAuth: {},
    companies: [],
    completeness: 0,
    ...overrides,
  };
  return {
    ...base,
    completeness:
      overrides.completeness ?? computeProfileCompleteness(base),
  };
}
