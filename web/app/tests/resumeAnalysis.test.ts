import { describe, expect, it } from "vitest";
import type { JobRow } from "../db/schema";
import { buildDefaultCandidateProfile, type CandidateProfile } from "../lib/matching";
import {
  analyzeResumeForJob,
  parseResumeText,
} from "../lib/resumeAnalysis";

const FIXED_NOW = Date.parse("2026-06-01T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

const RESUME = `Jane Doe
Final Year B.Tech in Computer Science, Graduating 2026
Target: Full Stack Developer
Skills: React, TypeScript, Node.js, Express, MongoDB, Git, Docker

Experience
- Web Development Intern at Acme Corp | Jun 2025 - Aug 2025
  Built internal dashboards using React and Node.js.

Projects
- Campus Marketplace — Built a MERN marketplace with React, Node.js, Express and MongoDB
- Portfolio Site: Personal site using Tailwind CSS and Vite

Links
https://github.com/janedoe
https://linkedin.com/in/janedoe
https://janedoe.dev`;

function makeInternshipJob(overrides: Partial<JobRow> = {}): JobRow {
  return {
    id: "job-intern-1",
    contentHash: "hash-job-intern-1",
    source: "greenhouse",
    externalId: "",
    company: "Acme",
    companySlug: "acme",
    title: "Full Stack Intern",
    location: "Remote - India",
    workMode: "remote",
    region: "india",
    roleCategory: "fullstack",
    experienceLevel: "internship",
    tagsJson: JSON.stringify([
      "react",
      "typescript",
      "nodejs",
      "nextjs",
      "mongodb",
    ]),
    tagsText: "react typescript nodejs nextjs mongodb",
    salaryMin: 30_000,
    salaryMax: 45_000,
    salaryCurrency: "INR",
    applyUrl: "https://example.com/apply/job-intern-1",
    sourceUrl: "",
    descriptionSnippet: "Build web apps with React, TypeScript and Node.js",
    descriptionHtml: "",
    descriptionKey: "",
    postedAt: new Date(FIXED_NOW - DAY_MS).toISOString(),
    firstSeenAt: new Date(FIXED_NOW - DAY_MS).toISOString(),
    lastSeenAt: new Date(FIXED_NOW - DAY_MS).toISOString(),
    isActive: true,
    canonicalKey: "",
    yearsMin: null,
    yearsMax: null,
    qualityScore: 86,
    intelligenceJson: JSON.stringify({
      requiredSkills: ["react", "typescript", "nodejs", "nextjs"],
      optionalSkills: ["redux", "mongodb", "redis"],
      seniority: "internship",
    }),
    geoScope: "",
    salaryUsdMax: null,
    ...overrides,
  };
}

function profileFromResume(): CandidateProfile {
  const parsed = parseResumeText(RESUME);
  const profile = buildDefaultCandidateProfile({
    id: "profile-resume",
    name: "Jane Doe",
    isDefault: true,
    targetTitles: parsed.targetTitles,
    roles: ["fullstack", "backend", "frontend"],
    workModes: ["remote"],
    regions: ["india"],
    preferredLocations: ["Dehradun", "Rishikesh"],
    experienceLevels: ["internship", "entry"],
    yearsExperience: parsed.yearsExperience,
    educationLevel: parsed.educationLevel,
    degree: parsed.degree,
    graduationYear: parsed.graduationYear,
    skills: parsed.skills.map((name) => ({
      name,
      level: name === "react" ? "advanced" : "intermediate",
    })),
    excludedSkills: [],
    projects: parsed.projects,
    experience: parsed.internships,
    links: parsed.links,
    resumeText: RESUME,
    salaryMin: null,
    salaryCurrency: "INR",
    salaryOnly: false,
    workAuth: { india: true },
    companies: [],
  });
  return profile;
}

describe("parseResumeText", () => {
  it("extracts grounded skills, education, projects, internships, and links", () => {
    const parsed = parseResumeText(RESUME);

    expect(parsed.skills).toEqual(
      expect.arrayContaining([
        "react",
        "typescript",
        "nodejs",
        "express",
        "mongodb",
        "git",
        "docker",
      ]),
    );
    expect(parsed.educationLevel).toBe("bachelors");
    expect(parsed.degree).toContain("B.Tech");
    expect(parsed.degree).toContain("Computer Science");
    expect(parsed.graduationYear).toBe(2026);
    expect(parsed.targetTitles).toContain("Full Stack Developer");

    expect(parsed.projects).toHaveLength(2);
    const marketplace = parsed.projects.find((project) =>
      project.name.includes("Campus Marketplace"),
    );
    expect(marketplace).toBeDefined();
    expect(marketplace?.tech).toEqual(
      expect.arrayContaining(["react", "nodejs", "express", "mongodb"]),
    );
    const portfolio = parsed.projects.find((project) =>
      project.name.includes("Portfolio"),
    );
    expect(portfolio?.tech).toEqual(
      expect.arrayContaining(["tailwind", "vite"]),
    );

    expect(parsed.internships).toHaveLength(1);
    expect(parsed.internships[0]).toMatchObject({
      role: "Web Development Intern",
      company: "Acme Corp",
      type: "internship",
    });
    expect(parsed.internships[0]?.duration).toContain("Jun 2025");
    expect(parsed.internships[0]?.duration).toContain("Aug 2025");

    expect(parsed.links.github).toBe("https://github.com/janedoe");
    expect(parsed.links.linkedin).toBe("https://linkedin.com/in/janedoe");
    expect(parsed.links.portfolio).toBe("https://janedoe.dev");
  });

  it("never fabricates data for minimal or empty resumes", () => {
    const minimal = parseResumeText("Hello world");
    expect(minimal.skills).toEqual([]);
    expect(minimal.educationLevel).toBe("unknown");
    expect(minimal.degree).toBe("");
    expect(minimal.graduationYear).toBeNull();
    expect(minimal.yearsExperience).toBe(0);
    expect(minimal.targetTitles).toEqual([]);
    expect(minimal.projects).toEqual([]);
    expect(minimal.internships).toEqual([]);
    expect(minimal.links).toEqual({});

    const empty = parseResumeText("");
    expect(empty.skills).toEqual([]);
    expect(empty.graduationYear).toBeNull();
    expect(empty.projects).toEqual([]);
  });

  it("reads explicit years of experience without inventing values", () => {
    const parsed = parseResumeText(
      "Software Engineer with 2.5 years of experience building APIs with Node.js.",
    );
    expect(parsed.yearsExperience).toBe(2.5);
    expect(parsed.educationLevel).toBe("unknown");
    expect(parsed.graduationYear).toBeNull();
  });
});

describe("analyzeResumeForJob", () => {
  it("analyzes the final-year CSE resume against a remote India internship", () => {
    const profile = profileFromResume();
    const job = makeInternshipJob();
    const analysis = analyzeResumeForJob(profile, job);

    expect(analysis.matchPercent).toBeGreaterThanOrEqual(65);
    expect(analysis.missingRequiredSkills).toEqual(["nextjs"]);
    expect(analysis.missingOptionalSkills).toEqual(
      expect.arrayContaining(["redux", "redis"]),
    );
    expect(analysis.satisfiedRequirements).toEqual(
      expect.arrayContaining([
        "Skill: React",
        "Skill: TypeScript",
        "Skill: Node.js",
        "Optional skill: MongoDB",
        "Experience level: internship",
        "Location: Remote - India",
      ]),
    );

    const projectNames = analysis.relevantProjects.map((project) => project.name);
    expect(projectNames).toContain("Campus Marketplace");

    expect(
      analysis.suggestions.some((suggestion) =>
        suggestion.includes("transferable"),
      ),
    ).toBe(true);
    expect(
      analysis.suggestions.some((suggestion) => suggestion.includes("Redis")),
    ).toBe(true);

    expect(analysis.interviewTopics).toEqual(
      expect.arrayContaining(["React", "TypeScript", "Node.js", "Next.js"]),
    );
  });

  it("grounds suggestions in job-description skills only", () => {
    const profile = profileFromResume();
    const job = makeInternshipJob({
      intelligenceJson: JSON.stringify({
        requiredSkills: ["react", "typescript"],
        optionalSkills: ["nextjs", "mysql"],
      }),
    });
    const analysis = analyzeResumeForJob(profile, job);
    expect(analysis.missingRequiredSkills).toEqual([]);
    expect(analysis.missingOptionalSkills).toEqual(
      expect.arrayContaining(["nextjs", "mysql"]),
    );
    for (const suggestion of analysis.suggestions) {
      expect(suggestion.toLowerCase()).not.toContain("python");
      expect(suggestion.toLowerCase()).not.toContain("java");
    }
    expect(
      analysis.suggestions.some((suggestion) => suggestion.includes("Next.js")),
    ).toBe(true);
  });

  it("scores ineligible senior roles lower and reports the reason", () => {
    const profile = profileFromResume();
    const internship = analyzeResumeForJob(profile, makeInternshipJob());
    const senior = analyzeResumeForJob(
      profile,
      makeInternshipJob({
        id: "job-senior-1",
        title: "Senior Full Stack Engineer",
        experienceLevel: "senior",
        yearsMin: 5,
        yearsMax: 8,
      }),
    );
    expect(senior.matchPercent).toBeLessThan(internship.matchPercent);
    expect(
      senior.suggestions.some((suggestion) =>
        suggestion.includes("5+ years"),
      ),
    ).toBe(true);
  });

  it("suggests adding projects when the profile has none", () => {
    const profile = buildDefaultCandidateProfile({
      skills: [{ name: "react", level: "intermediate" }],
      experienceLevels: ["internship"],
      workModes: ["remote"],
      regions: ["india"],
    });
    const analysis = analyzeResumeForJob(profile, makeInternshipJob());
    expect(
      analysis.suggestions.some((suggestion) =>
        suggestion.includes("Add projects"),
      ),
    ).toBe(true);
    expect(analysis.relevantProjects).toEqual([]);
  });
});
