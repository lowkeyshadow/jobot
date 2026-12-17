import type { JobRow } from "../db/schema";
import { parseJobIntelligence } from "../db/queries";
import {
  scoreJobForCandidate,
  type CandidateProfile,
  type CandidateProject,
} from "./matching";
import { evaluateSkillCoverage, extractSkillMentions, normalizeSkill } from "./skillGraph";

export interface ParsedResume {
  skills: string[];
  educationLevel: string;
  degree: string;
  graduationYear: number | null;
  yearsExperience: number;
  targetTitles: string[];
  projects: CandidateProject[];
  internships: Array<{
    role: string;
    company: string;
    duration: string;
    summary: string;
    type: "internship" | "fulltime" | "freelance";
  }>;
  links: Record<string, string>;
}

export interface ResumeJobAnalysis {
  matchPercent: number;
  satisfiedRequirements: string[];
  missingRequiredSkills: string[];
  missingOptionalSkills: string[];
  relevantProjects: CandidateProject[];
  suggestions: string[];
  interviewTopics: string[];
}

const SECTION_STOP_REGEX =
  /^\s*(?:#+\s*)?(education|experience|work experience|internships?|internship experience|professional experience|employment|projects?|personal projects|academic projects|key projects|skills|technical skills|achievements?|certifications?|links?|contact|summary|objective|profile|awards?)\s*:?\s*$/i;

const DEGREE_PATTERN =
  /\b(ph\.?\s?d|doctorate|m\.?\s?tech|mtech|m\.?\s?e\.|m\.?\s?sc|msc|mca|mba|master(?:'s)?(?:\s+of\s+[a-z]+)?|b\.?\s?tech|btech|b\.e\.|b\.?\s?sc|bsc|bca|b\.?\s?com|bcom|bachelor(?:'s)?(?:\s+of\s+[a-z]+)?|diploma)\b/i;

const KNOWN_TITLES: ReadonlyArray<readonly [string, RegExp]> = [
  ["Full Stack Developer", /\bfull[\s-]?stack (?:developer|engineer)\b/i],
  ["Frontend Developer", /\bfront[\s-]?end (?:developer|engineer)\b/i],
  ["Backend Developer", /\bback[\s-]?end (?:developer|engineer)\b/i],
  ["Software Engineer", /\bsoftware (?:engineer|developer)\b/i],
  ["SDE", /\bsde\b/i],
  ["Data Scientist", /\bdata scientist\b/i],
  ["ML Engineer", /\b(?:ml|machine learning) engineer\b/i],
  ["AI Engineer", /\bai engineer\b/i],
  ["DevOps Engineer", /\bdevops engineer\b/i],
  ["Mobile Developer", /\bmobile (?:developer|engineer)\b/i],
  ["Android Developer", /\bandroid (?:developer|engineer)\b/i],
  ["iOS Developer", /\bios (?:developer|engineer)\b/i],
  ["Product Manager", /\bproduct manager\b/i],
  ["Web Developer", /\bweb (?:developer|engineer)\b/i],
  ["React Developer", /\breact (?:developer|engineer)\b/i],
  ["QA Engineer", /\bqa (?:engineer|tester)\b/i],
];

const MONTH_RANGE_PATTERN =
  /\b((?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+)?(20\d{2})\s*(?:-|–|—|to)\s*((?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+)?(20\d{2}|present|current|now)\b/i;

function uniqueStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (trimmed && !seen.has(trimmed.toLowerCase())) {
      seen.add(trimmed.toLowerCase());
      result.push(trimmed);
    }
  }
  return result;
}

function stripBullet(line: string): string {
  return line.replace(/^\s*(?:[-*•]+|\d+[.)])\s*/, "").trim();
}

function isSectionHeading(line: string, names: readonly string[]): boolean {
  const trimmed = line.trim().replace(/^#+\s*/, "").replace(/:$/, "").trim();
  const lower = trimmed.toLowerCase();
  return names.some((name) => lower === name);
}

function extractSection(lines: readonly string[], headings: readonly string[]): string[] | null {
  for (let index = 0; index < lines.length; index += 1) {
    if (isSectionHeading(lines[index], headings)) {
      const collected: string[] = [];
      for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
        const line = lines[cursor];
        if (!line.trim()) {
          if (collected.length > 0) {
            // Blank line ends a section only if it is followed by another heading.
            const nextNonEmpty = lines
              .slice(cursor + 1)
              .find((candidate) => candidate.trim().length > 0);
            if (nextNonEmpty && SECTION_STOP_REGEX.test(nextNonEmpty)) {
              break;
            }
          }
          continue;
        }
        if (SECTION_STOP_REGEX.test(line) && !isSectionHeading(line, headings)) {
          break;
        }
        collected.push(line);
      }
      const meaningful = collected.filter((line) => line.trim().length > 0);
      if (meaningful.length > 0) {
        return meaningful;
      }
    }
  }
  return null;
}

function extractUrl(text: string): string | undefined {
  const match = text.match(/https?:\/\/[^\s),]+/i);
  if (!match) {
    return undefined;
  }
  return match[0].replace(/[.,;:]+$/, "");
}

function parseLinks(text: string): Record<string, string> {
  const links: Record<string, string> = {};
  const github = text.match(
    /https?:\/\/(?:www\.)?github\.com\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)?\/?/i,
  );
  if (github) {
    links.github = github[0].replace(/[.,;:]+$/, "");
  }
  const linkedin = text.match(
    /https?:\/\/(?:www\.)?linkedin\.com\/in\/[A-Za-z0-9_.%-]+\/?/i,
  );
  if (linkedin) {
    links.linkedin = linkedin[0].replace(/[.,;:]+$/, "");
  }
  const allUrls = text.match(/https?:\/\/[^\s),]+/gi) ?? [];
  const portfolio = allUrls.find((url) => {
    const lower = url.toLowerCase();
    return !lower.includes("github.com") && !lower.includes("linkedin.com");
  });
  if (portfolio) {
    links.portfolio = portfolio.replace(/[.,;:]+$/, "");
  }
  return links;
}

function detectEducationLevel(text: string): string {
  const lower = text.toLowerCase();
  if (/\bph\.?\s?d\b|\bdoctorate\b/.test(lower)) return "phd";
  if (
    /\b(?:master(?:'s)?|m\.?\s?tech|mtech|mba|mca|m\.?\s?sc|msc|m\.?\s?e\.)\b/.test(
      lower,
    )
  ) {
    return "masters";
  }
  if (
    /\b(?:bachelor(?:'s)?|b\.?\s?tech|btech|b\.e\.|b\.?\s?sc|bsc|bca|b\.?\s?com|bcom)\b/.test(
      lower,
    )
  ) {
    return "bachelors";
  }
  if (/\bdiploma\b/.test(lower)) return "diploma";
  if (/\bhigh school\b|\b12th\b|\bsenior secondary\b/.test(lower)) {
    return "highschool";
  }
  return "unknown";
}

function extractDegree(lines: readonly string[]): string {
  for (const line of lines) {
    const match = line.match(DEGREE_PATTERN);
    if (!match) {
      continue;
    }
    const base = match[0].replace(/\s+/g, " ").trim();
    const remainder = line.slice((match.index ?? 0) + match[0].length);
    const inMatch = remainder.match(/^\s+in\s+([A-Za-z &]{2,40})/i);
    if (inMatch) {
      const field = inMatch[1]
        .replace(/\s+/g, " ")
        .split(/,|\||;|\.|\(/)[0]
        .trim();
      if (field) {
        return `${base} in ${field}`;
      }
    }
    return base;
  }
  return "";
}

function extractGraduationYear(lines: readonly string[]): number | null {
  for (const line of lines) {
    const match = line.match(
      /(?:graduat\w*|graduation|batch(?:\s+of)?|class\s+of|expected(?:\s+in)?)\D{0,20}((?:19|20)\d{2})/i,
    );
    if (match) {
      const year = Number.parseInt(match[1], 10);
      if (year >= 1990 && year <= 2040) {
        return year;
      }
    }
  }
  let candidate: number | null = null;
  for (const line of lines) {
    if (
      !/education|b\.?tech|bachelor|master|university|college|institute|graduat/i.test(
        line,
      )
    ) {
      continue;
    }
    const years = line.match(/\b(20[1-3]\d)\b/g);
    if (!years) {
      continue;
    }
    for (const raw of years) {
      const year = Number.parseInt(raw, 10);
      if (year >= 2010 && year <= 2035) {
        candidate = candidate == null ? year : Math.max(candidate, year);
      }
    }
  }
  return candidate;
}

function extractYearsExperience(text: string): number {
  const lower = text.toLowerCase();
  let years = 0;
  const yearMatches = lower.matchAll(/\b(\d+(?:\.\d+)?)\+?\s*(?:years?|yrs?)\b/g);
  for (const match of yearMatches) {
    const value = Number.parseFloat(match[1]);
    if (Number.isFinite(value)) {
      years = Math.max(years, value);
    }
  }
  const monthMatches = lower.matchAll(/\b(\d{1,2})\s*months?\b/g);
  for (const match of monthMatches) {
    const value = Number.parseInt(match[1], 10);
    if (Number.isFinite(value)) {
      years = Math.max(years, value / 12);
    }
  }
  return Math.max(0, Math.round(years * 10) / 10);
}

function extractTargetTitles(lines: readonly string[]): string[] {
  const titles: string[] = [];
  for (const line of lines) {
    const explicit = line.match(
      /(?:target(?:ed)?\s+(?:role|title|position)|objective|seeking)\s*[:-]\s*([^\n]{2,80})/i,
    );
    if (explicit) {
      const cleaned = explicit[1].split(/[,.;|]/)[0].trim();
      if (cleaned) {
        titles.push(cleaned);
      }
    }
  }
  const text = lines.join("\n");
  for (const [label, pattern] of KNOWN_TITLES) {
    if (pattern.test(text)) {
      titles.push(label);
    }
  }
  return uniqueStrings(titles).slice(0, 6);
}

function extractMonthRange(text: string): string {
  const match = text.match(MONTH_RANGE_PATTERN);
  return match ? match[0].trim() : "";
}

function parseProjects(sectionLines: readonly string[]): CandidateProject[] {
  const projects: CandidateProject[] = [];
  for (const raw of sectionLines) {
    const line = stripBullet(raw);
    if (!line) {
      continue;
    }
    const url = extractUrl(line);
    const delimiter = line.match(/^(.{2,80}?)\s*(?:[—–]|\||:|\s-\s)\s*(.+)$/);
    let name: string;
    let summary: string;
    if (delimiter) {
      name = delimiter[1].trim();
      summary = delimiter[2].trim();
    } else {
      name = line.slice(0, 60).trim();
      summary = line;
    }
    const tech = extractSkillMentions(`${name} ${summary}`);
    projects.push({
      name,
      summary,
      tech,
      ...(url ? { url } : {}),
    });
  }
  return projects.slice(0, 10);
}

function parseExperienceEntries(
  sectionLines: readonly string[],
): ParsedResume["internships"] {
  const entries: ParsedResume["internships"] = [];
  for (const raw of sectionLines) {
    const line = stripBullet(raw);
    if (!line) {
      continue;
    }
    const lower = line.toLowerCase();
    const type: "internship" | "fulltime" | "freelance" = lower.includes("intern")
      ? "internship"
      : lower.includes("freelance")
        ? "freelance"
        : "fulltime";

    const duration = extractMonthRange(line);
    let working = line;
    if (duration) {
      working = working
        .replace(duration, "")
        .replace(/[\s|—–-]+$/, "")
        .replace(/^[\s|—–-]+/, "")
        .trim();
    }

    let role: string;
    let company = "";
    const atMatch = working.match(/^(.+?)\s+at\s+(.+)$/i);
    if (atMatch) {
      role = atMatch[1].trim();
      company = atMatch[2].trim();
    } else {
      const parts = working
        .split(/\s*(?:[—–|]|\s-\s)\s*/)
        .map((part) => part.trim())
        .filter(Boolean);
      if (parts.length >= 2) {
        role = parts[0];
        company = parts[1];
      } else if (entries.length > 0 && !duration) {
        entries[entries.length - 1].summary = [entries[entries.length - 1].summary, line]
          .filter(Boolean)
          .join(" ")
          .trim();
        continue;
      } else {
        role = working.trim();
      }
    }

    role = role.replace(/[\s,;|-]+$/, "").trim();
    company = company.replace(/[\s,;|-]+$/, "").trim();
    const cleanedDuration =
      duration ||
      (working.match(/\b\d+\s*(?:months?|years?)\b/i)?.[0] ?? "");

    entries.push({
      role: role.slice(0, 120),
      company: company.slice(0, 120),
      duration: cleanedDuration,
      summary: "",
      type,
    });
  }
  return entries.slice(0, 10);
}

export function parseResumeText(text: string): ParsedResume {
  const source = (text ?? "").replace(/\r\n/g, "\n").trim();
  if (!source) {
    return {
      skills: [],
      educationLevel: "unknown",
      degree: "",
      graduationYear: null,
      yearsExperience: 0,
      targetTitles: [],
      projects: [],
      internships: [],
      links: {},
    };
  }

  const lines = source.split("\n");
  const skills = extractSkillMentions(source);
  const educationLevel = detectEducationLevel(source);
  const degree = extractDegree(lines);
  const graduationYear = extractGraduationYear(lines);
  const yearsExperience = extractYearsExperience(source);
  const targetTitles = extractTargetTitles(lines);
  const links = parseLinks(source);

  const projectSection = extractSection(lines, [
    "projects",
    "personal projects",
    "academic projects",
    "key projects",
  ]);
  const projects = projectSection ? parseProjects(projectSection) : [];

  const experienceSection = extractSection(lines, [
    "experience",
    "work experience",
    "internships",
    "internship experience",
    "professional experience",
    "employment",
  ]);
  let internships: ParsedResume["internships"];
  if (experienceSection) {
    internships = parseExperienceEntries(experienceSection);
  } else {
    const inline = lines.filter((line) => /\bintern\b/i.test(line) && /\bat\b/i.test(line));
    internships = inline.length > 0 ? parseExperienceEntries(inline) : [];
  }

  return {
    skills,
    educationLevel,
    degree,
    graduationYear,
    yearsExperience,
    targetTitles,
    projects,
    internships,
    links,
  };
}

function formatSkillName(skill: string): string {
  const special: Record<string, string> = {
    typescript: "TypeScript",
    javascript: "JavaScript",
    nodejs: "Node.js",
    nextjs: "Next.js",
    postgresql: "PostgreSQL",
    mongodb: "MongoDB",
    react: "React",
    reactnative: "React Native",
    "react-native": "React Native",
    cpp: "C++",
    csharp: "C#",
    html: "HTML",
    css: "CSS",
    sql: "SQL",
    rest: "REST APIs",
    graphql: "GraphQL",
    aws: "AWS",
    gcp: "GCP",
    azure: "Azure",
    devops: "DevOps",
    kubernetes: "Kubernetes",
    docker: "Docker",
    redux: "Redux",
    tailwind: "Tailwind CSS",
    vitest: "Vitest",
    jest: "Jest",
  };
  const normalized = normalizeSkill(skill);
  if (special[normalized]) {
    return special[normalized];
  }
  if (special[skill.toLowerCase()]) {
    return special[skill.toLowerCase()];
  }
  return normalized
    .split(/[-_]/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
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

function projectOverlap(
  project: CandidateProject,
  targetSkills: ReadonlySet<string>,
): number {
  const mentioned = extractSkillMentions(
    `${project.name} ${project.summary} ${project.tech.join(" ")}`,
  );
  let overlap = 0;
  for (const skill of mentioned) {
    if (targetSkills.has(normalizeSkill(skill))) {
      overlap += 1;
    }
  }
  return overlap;
}

export function analyzeResumeForJob(
  profile: CandidateProfile,
  job: JobRow,
): ResumeJobAnalysis {
  const intelligence = parseJobIntelligence(job);
  const jobTags = parseJobTags(job.tagsJson);
  const requiredSkills =
    intelligence.requiredSkills.length > 0
      ? intelligence.requiredSkills
      : jobTags;
  const optionalSkills = intelligence.optionalSkills;

  const targetSkills = new Set(
    [...requiredSkills, ...optionalSkills, ...jobTags]
      .map(normalizeSkill)
      .filter(Boolean),
  );

  const coverage = evaluateSkillCoverage(
    profile.skills.map((skill) => skill.name),
    requiredSkills,
    optionalSkills,
    jobTags,
  );
  const score = scoreJobForCandidate(job, profile);

  const requiredNormalized = new Set(requiredSkills.map(normalizeSkill).filter(Boolean));
  const satisfiedRequirements: string[] = [];
  for (const skill of coverage.matchedSkills) {
    if (requiredNormalized.has(skill)) {
      satisfiedRequirements.push(`Skill: ${formatSkillName(skill)}`);
    }
  }
  for (const skill of coverage.matchedSkills) {
    if (
      !requiredNormalized.has(skill) &&
      new Set(optionalSkills.map(normalizeSkill)).has(skill)
    ) {
      satisfiedRequirements.push(`Optional skill: ${formatSkillName(skill)}`);
    }
  }
  const yearsMin =
    typeof job.yearsMin === "number" ? job.yearsMin : null;
  if (yearsMin != null && profile.yearsExperience >= yearsMin) {
    satisfiedRequirements.push(
      `Experience: ${profile.yearsExperience} years meets ${yearsMin}+ requirement`,
    );
  }
  if (
    profile.experienceLevels.includes(job.experienceLevel as CandidateProfile["experienceLevels"][number])
  ) {
    satisfiedRequirements.push(`Experience level: ${job.experienceLevel}`);
  }
  if (score.locationMatch >= 70) {
    satisfiedRequirements.push(`Location: ${job.location}`);
  }

  const relevantProjects = profile.projects
    .map((project) => ({
      project,
      overlap: projectOverlap(project, targetSkills),
    }))
    .filter((entry) => entry.overlap > 0)
    .sort(
      (a, b) =>
        b.overlap - a.overlap ||
        a.project.name.localeCompare(b.project.name),
    )
    .slice(0, 5)
    .map((entry) => entry.project);

  const suggestions: string[] = [];
  const learnableSet = new Set(coverage.learnableMissingSkills);
  for (const skill of coverage.missingRequiredSkills.slice(0, 5)) {
    const label = formatSkillName(skill);
    if (learnableSet.has(skill)) {
      suggestions.push(
        `Highlight transferable skills to cover ${label}`,
      );
    } else {
      suggestions.push(
        `Add a project or experience demonstrating ${label}`,
      );
    }
  }
  for (const skill of coverage.missingOptionalSkills.slice(0, 3)) {
    const label = formatSkillName(skill);
    if (learnableSet.has(skill)) {
      suggestions.push(`Mention familiarity with ${label} (optional)`);
    } else {
      suggestions.push(`Consider adding ${label} experience (optional)`);
    }
  }
  if (profile.projects.length === 0 && requiredSkills.length > 0) {
    suggestions.push(
      `Add projects showcasing ${requiredSkills
        .slice(0, 3)
        .map(formatSkillName)
        .join(", ")}`,
    );
  }
  if (yearsMin != null && profile.yearsExperience < yearsMin) {
    suggestions.push(
      `Emphasize internships and projects to offset ${yearsMin}+ years requirement`,
    );
  }
  if (profile.projects.length > 0 && relevantProjects.length === 0 && targetSkills.size > 0) {
    suggestions.push(
      "Rework project descriptions to surface skills named in the job description",
    );
  }

  const interviewTopics = Array.from(
    new Set(
      [
        ...requiredSkills,
        ...coverage.matchedSkills,
        ...optionalSkills,
        ...jobTags,
      ]
        .map(normalizeSkill)
        .filter((skill) => skill && (requiredNormalized.has(skill) || targetSkills.has(skill))),
    ),
  )
    .slice(0, 8)
    .map(formatSkillName);

  return {
    matchPercent: score.overallMatch,
    satisfiedRequirements: uniqueStrings(satisfiedRequirements),
    missingRequiredSkills: coverage.missingRequiredSkills,
    missingOptionalSkills: coverage.missingOptionalSkills,
    relevantProjects,
    suggestions: uniqueStrings(suggestions),
    interviewTopics,
  };
}
