import { describe, expect, it } from "vitest";
import type { JobRow } from "../db/schema";
import {
  buildDefaultCandidateProfile,
  scoreJobForCandidate,
  type CandidateProfile,
} from "../lib/matching";
import { normalizeUserInterests } from "../lib/interests";

const FIXED_NOW = Date.parse("2026-06-01T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

function isoAt(msAgo: number): string {
  return new Date(FIXED_NOW - msAgo).toISOString();
}

function makeJob(overrides: Partial<JobRow> = {}): JobRow {
  return {
    id: "job-1",
    contentHash: "hash-1",
    source: "greenhouse",
    externalId: "",
    company: "Acme",
    companySlug: "acme",
    title: "Software Engineer",
    location: "Remote",
    workMode: "remote",
    region: "global",
    roleCategory: "backend",
    experienceLevel: "mid",
    tagsJson: JSON.stringify(["react", "typescript", "nodejs"]),
    tagsText: "react typescript nodejs",
    salaryMin: 100_000,
    salaryMax: 150_000,
    salaryCurrency: "USD",
    applyUrl: "https://example.com/apply/1",
    sourceUrl: "",
    descriptionSnippet: "Build web apps",
    descriptionHtml: "",
    descriptionKey: "",
    postedAt: isoAt(1 * DAY_MS),
    firstSeenAt: isoAt(1 * DAY_MS),
    lastSeenAt: isoAt(1 * DAY_MS),
    isActive: true,
    canonicalKey: "",
    yearsMin: null,
    yearsMax: null,
    qualityScore: 80,
    intelligenceJson: "{}",
    geoScope: "",
    salaryUsdMax: null,
    ...overrides,
  };
}

function makeProfile(overrides: Partial<CandidateProfile> = {}): CandidateProfile {
  const base = buildDefaultCandidateProfile({
    id: "p-1",
    name: "IC Engineer",
    targetTitles: ["Software Engineer", "Backend Engineer"],
    roles: ["backend", "frontend", "fullstack", "swe"],
    workModes: ["remote"],
    regions: ["india", "global"],
    experienceLevels: [],
    yearsExperience: 3,
    educationLevel: "bachelors",
    skills: [
      { name: "react", level: "intermediate" },
      { name: "typescript", level: "intermediate" },
      { name: "nodejs", level: "intermediate" },
    ],
    ...overrides,
  });
  return {
    ...base,
    completeness: overrides.completeness ?? base.completeness,
  } as CandidateProfile;
}

describe("quality gates", () => {
  it("senior software engineer with 5+ year requirement is ineligible for a 3-year candidate", () => {
    const profile = makeProfile({ yearsExperience: 3 });
    const job = makeJob({
      title: "Senior Software Engineer",
      experienceLevel: "senior",
      yearsMin: 5,
      yearsMax: 8,
    });
    const result = scoreJobForCandidate(job, profile, { now: FIXED_NOW });
    expect(result.eligibilityStatus).toBe("ineligible");
    expect(result.overallMatch).toBeLessThanOrEqual(45);
    expect(
      result.missingRequirements.some((item) => item.includes("5+ years")),
    ).toBe(true);
  });

  it("junior backend engineer is eligible for an experienced IC profile", () => {
    const profile = makeProfile({ yearsExperience: 3 });
    const job = makeJob({
      title: "Junior Backend Engineer",
      experienceLevel: "entry",
      yearsMin: null,
      yearsMax: null,
    });
    const result = scoreJobForCandidate(job, profile, { now: FIXED_NOW });
    expect(result.eligibilityStatus).not.toBe("ineligible");
    expect(result.experienceMatch).toBeGreaterThanOrEqual(75);
  });

  it("software engineering intern is eligible and early-career friendly", () => {
    const profile = makeProfile({
      yearsExperience: 0,
      experienceLevels: ["internship", "entry"],
    });
    const job = makeJob({
      title: "Software Engineering Intern",
      experienceLevel: "internship",
      yearsMin: null,
      yearsMax: null,
    });
    const result = scoreJobForCandidate(job, profile, { now: FIXED_NOW });
    expect(result.eligibilityStatus).not.toBe("ineligible");
    expect(
      result.reasons.some((r) => r.includes("Early-career friendly")),
    ).toBe(true);
  });

  it("marketing intern is non-technical and ineligible for an IC profile", () => {
    const profile = makeProfile();
    const job = makeJob({
      title: "Marketing Intern",
      roleCategory: "other",
      intelligenceJson: JSON.stringify({ functionalArea: "marketing" }),
    });
    const result = scoreJobForCandidate(job, profile, { now: FIXED_NOW });
    expect(result.eligibilityStatus).toBe("ineligible");
    expect(result.overallMatch).toBeLessThanOrEqual(25);
    expect(
      result.missingRequirements.some((item) =>
        item.includes("Non-technical role"),
      ),
    ).toBe(true);
  });

  it("senior product designer is non-technical and ineligible", () => {
    const profile = makeProfile();
    const job = makeJob({
      title: "Senior Product Designer",
      roleCategory: "other",
      intelligenceJson: JSON.stringify({ functionalArea: "design" }),
    });
    const result = scoreJobForCandidate(job, profile, { now: FIXED_NOW });
    expect(result.eligibilityStatus).toBe("ineligible");
    expect(result.overallMatch).toBeLessThanOrEqual(25);
  });

  it("associate general counsel is treated as senior non-technical, not entry", () => {
    const profile = makeProfile();
    const job = makeJob({
      title: "Associate General Counsel",
      roleCategory: "other",
      intelligenceJson: JSON.stringify({ functionalArea: "legal" }),
    });
    const result = scoreJobForCandidate(job, profile, { now: FIXED_NOW });
    expect(result.eligibilityStatus).toBe("ineligible");
    expect(result.overallMatch).toBeLessThanOrEqual(25);
    expect(result.missingRequirements.length).toBeGreaterThan(0);
  });

  it("remote US-only developer is ineligible for an India-targeting profile", () => {
    const profile = makeProfile({ regions: ["india", "global"] });
    const job = makeJob({
      title: "Remote Developer",
      region: "us",
      workMode: "remote",
      descriptionSnippet: "US only. Must be located in the US.",
    });
    const result = scoreJobForCandidate(job, profile, { now: FIXED_NOW });
    expect(result.eligibilityStatus).toBe("ineligible");
    expect(result.overallMatch).toBeLessThanOrEqual(35);
    expect(result.locationMatch).toBeLessThanOrEqual(15);
    expect(
      result.missingRequirements.some((item) =>
        item.includes("Geographic restriction"),
      ),
    ).toBe(true);
  });

  it("worldwide remote developer is eligible for an India-targeting profile", () => {
    const profile = makeProfile({ regions: ["india", "global"] });
    const job = makeJob({
      title: "Remote Developer",
      region: "global",
      workMode: "remote",
      intelligenceJson: JSON.stringify({
        geoScope: "worldwide",
        eligibleCountries: ["worldwide"],
      }),
    });
    const result = scoreJobForCandidate(job, profile, { now: FIXED_NOW });
    expect(result.eligibilityStatus).not.toBe("ineligible");
    expect(result.locationMatch).toBeGreaterThanOrEqual(80);
  });

  it("unclassified job is scored without being marked ineligible", () => {
    const profile = makeProfile();
    const job = makeJob({
      title: "Unspecified Role",
      roleCategory: "other",
      tagsJson: JSON.stringify([]),
      tagsText: "",
      intelligenceJson: "{}",
    });
    const result = scoreJobForCandidate(job, profile, { now: FIXED_NOW });
    expect(result.eligibilityStatus).not.toBe("ineligible");
    expect(result.overallMatch).toBeGreaterThanOrEqual(0);
  });

  it("profile with 'remote' in skills migrates it to workModes and keeps skills clean", () => {
    const normalized = normalizeUserInterests({
      skills: ["remote", "wfh", "react", "onsite", "typescript"],
      workModes: [],
    });
    expect(normalized.skills).not.toContain("remote");
    expect(normalized.skills).not.toContain("wfh");
    expect(normalized.skills).not.toContain("onsite");
    expect(normalized.skills).toEqual(
      expect.arrayContaining(["react", "typescript"]),
    );
    expect(normalized.workModes).toContain("remote");
  });

  it("strips experience and region tokens from skills and excludedSkills", () => {
    const normalized = normalizeUserInterests({
      skills: ["senior", "junior", "india", "us", "react"],
      excludedSkills: ["global", "entry", "php"],
    });
    expect(normalized.skills).toEqual(["react"]);
    expect(normalized.excludedSkills).toEqual(["php"]);
  });

  it("unknown geo returns eligibilityStatus uncertain and never eligible", () => {
    const profile = makeProfile();
    const job = makeJob({
      title: "Remote Software Engineer",
      region: "global",
      workMode: "remote",
      intelligenceJson: JSON.stringify({
        geoScope: "remote_unknown",
        eligibleCountries: [],
      }),
    });
    const result = scoreJobForCandidate(job, profile, { now: FIXED_NOW });
    expect(result.eligibilityStatus).toBe("uncertain");
    expect(result.geoEligibility).toBe("uncertain");
  });

  it("missing required skills appear in both missingRequirements and reasons", () => {
    const profile = makeProfile({ skills: [{ name: "react", level: "intermediate" }] });
    const job = makeJob({
      title: "Backend Engineer",
      intelligenceJson: JSON.stringify({
        requiredSkills: ["react", "python", "go"],
        optionalSkills: [],
      }),
    });
    const result = scoreJobForCandidate(job, profile, { now: FIXED_NOW });
    expect(result.missingRequiredSkills).toContain("python");
    expect(result.missingRequiredSkills).toContain("go");
    expect(
      result.missingRequirements.some((item) =>
        item.includes("Missing required skills:"),
      ),
    ).toBe(true);
    expect(
      result.reasons.some((reason) =>
        reason.includes("Missing required skills:"),
      ),
    ).toBe(true);
  });

  it("equity performance systems never appear in missingRequiredSkills", () => {
    const profile = makeProfile();
    const job = makeJob({
      title: "Software Engineer",
      tagsJson: JSON.stringify(["react", "typescript", "equity", "performance", "systems"]),
      intelligenceJson: "{}",
    });
    const result = scoreJobForCandidate(job, profile, { now: FIXED_NOW });
    expect(result.missingRequiredSkills).not.toContain("equity");
    expect(result.missingRequiredSkills).not.toContain("performance");
    expect(result.missingRequiredSkills).not.toContain("systems");
    expect(result.missingRequirements).not.toContain("equity");
    expect(result.missingRequirements).not.toContain("performance");
    expect(result.missingRequirements).not.toContain("systems");
  });
});
