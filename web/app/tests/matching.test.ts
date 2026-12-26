import { describe, expect, it } from "vitest";
import type { JobRow } from "../db/schema";
import type { JobIntelligence } from "../db/queries";
import {
  buildDefaultCandidateProfile,
  classifyJobGeo,
  computeProfileCompleteness,
  profileFromInterests,
  scoreJobForCandidate,
  type CandidateProfile,
} from "../lib/matching";
import { evaluateJobGeoEligibility } from "../lib/geo";
import {
  evaluateSkillCoverage,
  extractSkillMentions,
  getAdjacentSkills,
  normalizeSkill,
} from "../lib/skillGraph";
import { emptyUserInterests, type UserInterests } from "../lib/interests";

const FIXED_NOW = Date.parse("2026-06-01T12:00:00.000Z");
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function isoAt(base: number, msAgo: number): string {
  return new Date(base - msAgo).toISOString();
}

function makeJob(overrides: Partial<JobRow> = {}): JobRow {
  return {
    id: "job-1",
    contentHash: "hash-job-1",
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
    tagsJson: JSON.stringify(["react", "typescript", "nodejs", "nextjs"]),
    tagsText: "react typescript nodejs nextjs",
    salaryMin: 30_000,
    salaryMax: 45_000,
    salaryCurrency: "INR",
    applyUrl: "https://example.com/apply/job-1",
    sourceUrl: "",
    descriptionSnippet: "Build web apps with React and TypeScript",
    descriptionHtml: "",
    descriptionKey: "",
    postedAt: isoAt(FIXED_NOW, 1 * DAY_MS),
    firstSeenAt: isoAt(FIXED_NOW, 1 * DAY_MS),
    lastSeenAt: isoAt(FIXED_NOW, 1 * DAY_MS),
    isActive: true,
    canonicalKey: "",
    yearsMin: null,
    yearsMax: null,
    qualityScore: 82,
    intelligenceJson: JSON.stringify({
      requiredSkills: ["react", "typescript", "nodejs"],
      optionalSkills: ["nextjs", "redux", "redis"],
      seniority: "internship",
    }),
    geoScope: "",
    salaryUsdMax: null,
    ...overrides,
  };
}

function makeBenchmarkProfile(
  overrides: Partial<CandidateProfile> = {},
): CandidateProfile {
  const base: CandidateProfile = {
    id: "student-1",
    name: "Final Year CSE Student",
    isDefault: true,
    targetTitles: ["Full Stack Developer", "Software Engineer Intern"],
    roles: ["fullstack", "backend", "frontend"],
    workModes: ["remote"],
    regions: ["india"],
    preferredLocations: ["Dehradun", "Rishikesh"],
    experienceLevels: ["internship", "entry"],
    yearsExperience: 0,
    educationLevel: "bachelors",
    degree: "B.Tech in Computer Science",
    graduationYear: 2026,
    skills: [
      { name: "React", level: "advanced" },
      { name: "TypeScript", level: "intermediate" },
      { name: "Node.js", level: "intermediate" },
      { name: "MongoDB", level: "intermediate" },
    ],
    learningSkills: [],
    excludedSkills: [],
    projects: [
      {
        name: "Campus Marketplace",
        summary: "Built a MERN marketplace with React, Node.js, Express and MongoDB",
        tech: ["react", "nodejs", "express", "mongodb"],
        url: "https://github.com/student/campus-marketplace",
      },
    ],
    experience: [
      {
        role: "Web Development Intern",
        company: "Acme Corp",
        duration: "Jun 2025 - Aug 2025",
        summary: "",
        type: "internship",
      },
    ],
    links: { github: "https://github.com/student" },
    resumeText: "Final year CSE student skilled in React, TypeScript and Node.js.",
    salaryMin: null,
    salaryCurrency: "INR",
    salaryOnly: false,
    workAuth: { india: true },
    companies: [],
    completeness: 0,
  };
  const merged = { ...base, ...overrides };
  return {
    ...merged,
    completeness:
      overrides.completeness ?? computeProfileCompleteness(merged),
  };
}

describe("skillGraph", () => {
  it("normalizes canonical skill aliases", () => {
    expect(normalizeSkill("Node.js")).toBe("nodejs");
    expect(normalizeSkill("Next.js")).toBe("nextjs");
    expect(normalizeSkill("Postgres")).toBe("postgresql");
    expect(normalizeSkill("C++")).toBe("cpp");
    expect(normalizeSkill("React.js")).toBe("react");
  });

  it("exposes ecosystem adjacency for transferability", () => {
    const reactAdjacent = getAdjacentSkills("react");
    const skills = reactAdjacent.map((entry) => entry.skill);
    expect(skills).toContain("nextjs");
    expect(skills).toContain("redux");
    const postgresAdjacent = getAdjacentSkills("postgresql").map((e) => e.skill);
    expect(postgresAdjacent).toContain("mysql");
    expect(postgresAdjacent).toContain("sql");
  });

  it("evaluates exact, adjacent, missing, and learnable skills", () => {
    const coverage = evaluateSkillCoverage(
      ["React", "TypeScript"],
      ["react", "typescript", "nextjs"],
      ["redux", "redis"],
      ["react", "typescript", "nextjs", "redux", "redis"],
    );
    expect(coverage.matchedSkills).toEqual(
      expect.arrayContaining(["react", "typescript"]),
    );
    const adjacentByName = new Map(
      coverage.adjacentSkills.map((entry) => [entry.skill, entry]),
    );
    expect(adjacentByName.get("nextjs")?.strength).toBeGreaterThanOrEqual(0.5);
    expect(adjacentByName.get("redux")?.matchedVia).toBeDefined();
    expect(coverage.missingRequiredSkills).toEqual(["nextjs"]);
    expect(coverage.missingOptionalSkills).toEqual(
      expect.arrayContaining(["redux", "redis"]),
    );
    expect(coverage.learnableMissingSkills).toEqual(
      expect.arrayContaining(["nextjs", "redux"]),
    );
    expect(coverage.learnableMissingSkills).not.toContain("redis");
  });

  it("extracts only grounded technical skill mentions from text", () => {
    const skills = extractSkillMentions(
      "Built apps with React, TypeScript, Node.js, PostgreSQL and Docker in India",
    );
    expect(skills).toEqual(
      expect.arrayContaining([
        "react",
        "typescript",
        "nodejs",
        "postgresql",
        "docker",
      ]),
    );
    expect(skills).not.toContain("india");
    expect(skills).not.toContain("remote");
  });
});

describe("Candidate profile helpers", () => {
  it("computes profile completeness from filled sections", () => {
    const empty = buildDefaultCandidateProfile();
    const full = makeBenchmarkProfile();
    expect(computeProfileCompleteness(empty)).toBeLessThan(
      computeProfileCompleteness(full),
    );
    expect(computeProfileCompleteness(full)).toBeGreaterThan(70);
    expect(computeProfileCompleteness(full)).toBeLessThanOrEqual(100);

    const partial = buildDefaultCandidateProfile({
      skills: [{ name: "React", level: "beginner" }],
      roles: ["frontend"],
    });
    expect(computeProfileCompleteness(partial)).toBeGreaterThan(0);
    expect(computeProfileCompleteness(partial)).toBeLessThan(
      computeProfileCompleteness(full),
    );
  });

  it("adapts user interests into a candidate profile", () => {
    const interests: UserInterests = {
      ...emptyUserInterests(),
      roles: ["fullstack"],
      workModes: ["remote"],
      regions: ["india"],
      experienceLevels: ["internship"],
      skills: ["react", "typescript", "nodejs"],
      excludedSkills: ["php"],
      companies: ["acme"],
      salaryOnly: true,
    };
    const profile = profileFromInterests(interests);
    expect(profile.roles).toEqual(["fullstack"]);
    expect(profile.workModes).toEqual(["remote"]);
    expect(profile.regions).toEqual(["india"]);
    expect(profile.skills.map((skill) => skill.name)).toEqual([
      "react",
      "typescript",
      "nodejs",
    ]);
    expect(profile.excludedSkills).toEqual(["php"]);
    expect(profile.salaryOnly).toBe(true);
    expect(profile.completeness).toBe(computeProfileCompleteness(profile));
  });
});

describe("scoreJobForCandidate", () => {
  it("scores 0-year candidates 100 on internship/fresher and slightly lower on entry roles", () => {
    const profile = makeBenchmarkProfile({
      yearsExperience: 0,
      experienceLevels: ["internship", "fresher"],
    });

    const internship = scoreJobForCandidate(
      makeJob({
        title: "Software Engineering Intern",
        experienceLevel: "internship",
        yearsMin: null,
        yearsMax: null,
      }),
      profile,
      { now: FIXED_NOW },
    );
    const fresher = scoreJobForCandidate(
      makeJob({
        id: "job-fresher",
        title: "Graduate Software Engineer",
        experienceLevel: "fresher",
        yearsMin: null,
        yearsMax: null,
      }),
      profile,
      { now: FIXED_NOW },
    );
    const entry = scoreJobForCandidate(
      makeJob({
        id: "job-entry",
        title: "Software Engineer",
        experienceLevel: "entry",
        yearsMin: null,
        yearsMax: null,
      }),
      profile,
      { now: FIXED_NOW },
    );

    expect(internship.experienceMatch).toBe(100);
    expect(fresher.experienceMatch).toBe(100);
    expect(entry.experienceMatch).toBeGreaterThanOrEqual(75);
    expect(entry.experienceMatch).toBeLessThanOrEqual(85);
    expect(entry.experienceMatch).toBeLessThan(internship.experienceMatch);
  });

  it("scores a final-year CSE student for a remote India React/TS/Node internship", () => {
    const profile = makeBenchmarkProfile();
    const job = makeJob();
    const result = scoreJobForCandidate(job, profile, { now: FIXED_NOW });

    expect(result.eligibilityStatus).toBe("eligible");
    expect(result.matchedSkills).toEqual(
      expect.arrayContaining(["react", "typescript", "nodejs"]),
    );
    expect(result.missingRequiredSkills).toEqual([]);
    expect(result.missingOptionalSkills).toEqual(
      expect.arrayContaining(["nextjs", "redux", "redis"]),
    );
    expect(result.learnableMissingSkills).toEqual(
      expect.arrayContaining(["nextjs", "redux"]),
    );
    expect(result.learnableMissingSkills).not.toContain("redis");
    expect(result.skillsMatch).toBeGreaterThanOrEqual(60);
    expect(result.locationMatch).toBeGreaterThanOrEqual(80);
    expect(result.overallMatch).toBeGreaterThanOrEqual(70);
    expect(result.rankingScore).toBeGreaterThan(50);
    expect(result.reasons.some((reason) => reason.includes("alignment"))).toBe(
      true,
    );
    expect(result.reasons).toContain("Remote India compatible");
    expect(
      result.reasons.some((reason) => reason.includes("Missing optional:")),
    ).toBe(true);
  });

  it("does not reject or mark ineligible when optional skills are missing", () => {
    const profile = makeBenchmarkProfile();
    const job = makeJob({
      intelligenceJson: JSON.stringify({
        requiredSkills: ["react", "typescript"],
        optionalSkills: ["redis", "graphql"],
      }),
    });
    const result = scoreJobForCandidate(job, profile, { now: FIXED_NOW });
    expect(result.eligibilityStatus).toBe("eligible");
    expect(result.missingOptionalSkills).toEqual(
      expect.arrayContaining(["redis", "graphql"]),
    );
    expect(result.missingRequirements).toEqual([]);
  });

  it("marks a 5+ year requirement with a 0-year candidate as ineligible with hard penalty", () => {
    const profile = makeBenchmarkProfile();
    const eligibleJob = makeJob();
    const seniorJob = makeJob({
      id: "job-senior",
      title: "Senior Full Stack Engineer",
      experienceLevel: "senior",
      yearsMin: 5,
      yearsMax: 8,
      intelligenceJson: JSON.stringify({
        requiredSkills: ["react", "typescript", "nodejs"],
        optionalSkills: [],
      }),
    });

    const seniorResult = scoreJobForCandidate(seniorJob, profile, {
      now: FIXED_NOW,
    });
    const eligibleResult = scoreJobForCandidate(eligibleJob, profile, {
      now: FIXED_NOW,
    });

    expect(seniorResult.eligibilityStatus).toBe("ineligible");
    expect(seniorResult.overallMatch).toBeLessThanOrEqual(45);
    expect(
      seniorResult.missingRequirements.some((item) => item.includes("5+ years")),
    ).toBe(true);
    expect(seniorResult.rankingScore).toBeLessThan(eligibleResult.rankingScore);
  });

  it("penalizes explicit senior titles for early-career candidates", () => {
    const profile = makeBenchmarkProfile();
    const job = makeJob({
      title: "Senior Software Engineer",
      experienceLevel: "senior",
      yearsMin: null,
      yearsMax: null,
    });
    const result = scoreJobForCandidate(job, profile, { now: FIXED_NOW });
    expect(result.eligibilityStatus).toBe("stretch");
    expect(result.overallMatch).toBeLessThanOrEqual(75);
    expect(
      result.missingRequirements.some((item) => item.includes("Senior-level")),
    ).toBe(true);
  });

  it("marks excluded skills as ineligible", () => {
    const profile = makeBenchmarkProfile({ excludedSkills: ["php"] });
    const job = makeJob({
      tagsJson: JSON.stringify(["react", "php"]),
      intelligenceJson: JSON.stringify({
        requiredSkills: ["react", "php"],
        optionalSkills: [],
      }),
    });
    const result = scoreJobForCandidate(job, profile, { now: FIXED_NOW });
    expect(result.eligibilityStatus).toBe("ineligible");
    expect(
      result.missingRequirements.some((item) => item.includes("Excluded skill")),
    ).toBe(true);
  });

  it("applies recency decay, quality, source reliability, and feedback to rankingScore", () => {
    const profile = makeBenchmarkProfile();
    const recent = makeJob({ id: "recent", postedAt: isoAt(FIXED_NOW, 0) });
    const stale = makeJob({
      id: "stale",
      postedAt: isoAt(FIXED_NOW, 45 * DAY_MS),
    });
    const recentScore = scoreJobForCandidate(recent, profile, {
      now: FIXED_NOW,
    });
    const staleScore = scoreJobForCandidate(stale, profile, {
      now: FIXED_NOW,
    });
    expect(recentScore.rankingScore).toBeGreaterThan(staleScore.rankingScore);

    const highQuality = scoreJobForCandidate(
      makeJob({ id: "quality", qualityScore: 95 }),
      profile,
      { now: FIXED_NOW, sourceReliability: 1 },
    );
    const lowQuality = scoreJobForCandidate(
      makeJob({ id: "quality", qualityScore: 20 }),
      profile,
      { now: FIXED_NOW, sourceReliability: 0 },
    );
    expect(highQuality.rankingScore).toBeGreaterThan(lowQuality.rankingScore);

    const liked = scoreJobForCandidate(recent, profile, {
      now: FIXED_NOW,
      feedback: { jobId: "recent", signal: "like" },
    });
    const disliked = scoreJobForCandidate(recent, profile, {
      now: FIXED_NOW,
      feedback: { jobId: "recent", signal: "dislike" },
    });
    const applied = scoreJobForCandidate(recent, profile, {
      now: FIXED_NOW,
      feedback: { jobId: "recent", signal: "applied" },
    });
    expect(liked.rankingScore).toBeGreaterThan(disliked.rankingScore);
    expect(applied.rankingScore).toBeGreaterThanOrEqual(liked.rankingScore);

    const wrongJobFeedback = scoreJobForCandidate(recent, profile, {
      now: FIXED_NOW,
      feedback: { jobId: "other-job", signal: "dislike" },
    });
    expect(wrongJobFeedback.rankingScore).toBe(recentScore.rankingScore);
  });

  it("ranks a remote India internship above an unrelated onsite US senior role", () => {
    const profile = makeBenchmarkProfile();
    const goodJob = makeJob();
    const poorJob = makeJob({
      id: "job-poor",
      title: "Senior Ruby Onsite Engineer",
      location: "New York, USA",
      workMode: "onsite",
      region: "us",
      roleCategory: "backend",
      experienceLevel: "senior",
      yearsMin: 6,
      yearsMax: 10,
      tagsJson: JSON.stringify(["ruby", "rails"]),
      intelligenceJson: JSON.stringify({
        requiredSkills: ["ruby", "rails"],
        optionalSkills: [],
      }),
    });
    const good = scoreJobForCandidate(goodJob, profile, { now: FIXED_NOW });
    const poor = scoreJobForCandidate(poorJob, profile, { now: FIXED_NOW });
    expect(good.overallMatch).toBeGreaterThan(poor.overallMatch);
    expect(good.rankingScore).toBeGreaterThan(poor.rankingScore);
    expect(poor.eligibilityStatus).toBe("ineligible");
  });

  it("forces ineligible for early-career when yearsMin >= 5 even without a senior title", () => {
    const profile = makeBenchmarkProfile();
    const job = makeJob({
      id: "job-years-min",
      title: "Software Engineer",
      experienceLevel: "mid",
      yearsMin: 5,
      yearsMax: 8,
      intelligenceJson: JSON.stringify({
        requiredSkills: ["react", "typescript"],
        optionalSkills: [],
      }),
    });
    const result = scoreJobForCandidate(job, profile, { now: FIXED_NOW });
    expect(result.eligibilityStatus).toBe("ineligible");
    expect(
      result.missingRequirements.some((item) =>
        item.includes("5+ years required"),
      ),
    ).toBe(true);
  });

  it("never promotes non-technical job tags to required skills or missing required skills", () => {
    const profile = makeBenchmarkProfile();
    const job = makeJob({
      id: "job-non-tech-tags",
      title: "Software Engineer",
      tagsJson: JSON.stringify([
        "react",
        "typescript",
        "equity",
        "performance",
        "systems",
        "async",
        "saas",
      ]),
      intelligenceJson: "{}",
    });
    const result = scoreJobForCandidate(job, profile, { now: FIXED_NOW });
    expect(result.missingRequiredSkills).not.toContain("equity");
    expect(result.missingRequiredSkills).not.toContain("performance");
    expect(result.missingRequiredSkills).not.toContain("systems");
    expect(result.missingRequiredSkills).not.toContain("async");
    expect(result.missingRequiredSkills).not.toContain("saas");
    expect(result.missingRequirements).not.toContain("equity");
    expect(result.missingRequirements).not.toContain("performance");
    expect(result.missingRequirements).not.toContain("systems");
  });

  it("pushes missing required skills into both missingRequirements and reasons", () => {
    const profile = makeBenchmarkProfile({
      skills: [{ name: "react", level: "intermediate" }],
    });
    const job = makeJob({
      id: "job-missing-req",
      title: "Software Engineer",
      intelligenceJson: JSON.stringify({
        requiredSkills: ["react", "typescript", "go"],
        optionalSkills: [],
      }),
    });
    const result = scoreJobForCandidate(job, profile, { now: FIXED_NOW });
    expect(result.missingRequiredSkills).toContain("typescript");
    expect(result.missingRequiredSkills).toContain("go");
    expect(
      result.missingRequirements.some((item) =>
        item.includes("Missing required skills:") && item.includes("typescript"),
      ),
    ).toBe(true);
    expect(
      result.missingRequirements.some((item) =>
        item.includes("Missing required skills:") && item.includes("go"),
      ),
    ).toBe(true);
    expect(
      result.reasons.some((reason) =>
        reason.includes("Missing required skills:") && reason.includes("typescript"),
      ),
    ).toBe(true);
    expect(
      result.reasons.some((reason) =>
        reason.includes("Missing required skills:") && reason.includes("go"),
      ),
    ).toBe(true);
  });

  it("returns uncertain eligibility for unknown geo without marking eligible", () => {
    const profile = makeBenchmarkProfile();
    const job = makeJob({
      id: "job-unknown-geo",
      title: "Software Engineer",
      location: "Remote",
      workMode: "remote",
      region: "global",
      intelligenceJson: JSON.stringify({
        geoScope: "remote_unknown",
        eligibleCountries: [],
      }),
    });
    const result = scoreJobForCandidate(job, profile, { now: FIXED_NOW });
    expect(result.eligibilityStatus).toBe("uncertain");
    expect(result.geoEligibility).toBe("uncertain");
    expect(result.components).toBeDefined();
    expect(result.components.finalScore).toBe(result.overallMatch);
  });

  it("surfaces geoEligibility and components in the match result", () => {
    const profile = makeBenchmarkProfile();
    const job = makeJob();
    const result = scoreJobForCandidate(job, profile, { now: FIXED_NOW });
    expect(result.geoEligibility).toBe("eligible");
    expect(result.components).toEqual({
      roleScore: expect.any(Number),
      skillsScore: expect.any(Number),
      experienceScore: expect.any(Number),
      locationScore: expect.any(Number),
      workModeScore: expect.any(Number),
      freshnessScore: expect.any(Number),
      penalties: expect.any(Number),
      finalScore: expect.any(Number),
    });
    expect(result.components.finalScore).toBe(result.overallMatch);
    expect(result.components.skillsScore).toBe(result.skillsMatch);
    expect(result.components.experienceScore).toBe(result.experienceMatch);
    expect(result.components.locationScore).toBe(result.locationMatch);
    expect(result.scoreBreakdown).toEqual({
      role: { points: expect.any(Number), maxPoints: 25 },
      skills: { points: expect.any(Number), maxPoints: 30 },
      experience: { points: expect.any(Number), maxPoints: 20 },
      location: { points: expect.any(Number), maxPoints: 15 },
      workMode: { points: expect.any(Number), maxPoints: 5 },
      freshness: { points: expect.any(Number), maxPoints: 5 },
      penalties: { points: expect.any(Number), maxPoints: 0 },
    });
    expect(result.eligibilityReason).toBeTruthy();
  });

  it("applies proficiency weights and never credits learningSkills in skillsMatch", () => {
    const advancedProfile = makeBenchmarkProfile({
      skills: [{ name: "react", level: "advanced" }],
      learningSkills: ["kubernetes", "rust"],
    });
    const familiarProfile = makeBenchmarkProfile({
      skills: [{ name: "react", level: "familiar" }],
      learningSkills: ["kubernetes"],
    });
    const beginnerProfile = makeBenchmarkProfile({
      skills: [{ name: "react", level: "beginner" }],
      learningSkills: ["kubernetes"],
    });
    const job = makeJob({
      tagsJson: JSON.stringify(["react", "kubernetes"]),
      intelligenceJson: JSON.stringify({
        requiredSkills: ["react"],
        optionalSkills: ["kubernetes"],
      }),
    });

    const adv = scoreJobForCandidate(job, advancedProfile, { now: FIXED_NOW });
    const fam = scoreJobForCandidate(job, familiarProfile, { now: FIXED_NOW });
    const beg = scoreJobForCandidate(job, beginnerProfile, { now: FIXED_NOW });

    expect(adv.skillsMatch).toBeGreaterThan(fam.skillsMatch);
    expect(fam.skillsMatch).toBeGreaterThan(beg.skillsMatch);
    expect(adv.matchedSkills).toEqual(["react"]);
    expect(adv.matchedSkills).not.toContain("kubernetes");
    expect(adv.learningAlignedSkills).toEqual(["kubernetes"]);
    expect(adv.reasons).toContain("Learning goal match: kubernetes");
  });

  it("scores >=75% when all required skills are met even if optional skills are missing", () => {
    const profile = makeBenchmarkProfile({
      skills: [
        { name: "react", level: "advanced" },
        { name: "typescript", level: "advanced" },
      ],
    });
    const job = makeJob({
      tagsJson: JSON.stringify(["react", "typescript", "graphql", "redis", "terraform"]),
      intelligenceJson: JSON.stringify({
        requiredSkills: ["react", "typescript"],
        optionalSkills: ["graphql", "redis", "terraform"],
      }),
    });
    const result = scoreJobForCandidate(job, profile, { now: FIXED_NOW });
    expect(result.skillsMatch).toBeGreaterThanOrEqual(75);
  });

  it("labels conservative adjacent transferable skills and penalizes low quality jobs", () => {
    const profile = makeBenchmarkProfile({
      skills: [{ name: "docker", level: "advanced" }],
    });
    const cleanJob = makeJob({
      tagsJson: JSON.stringify(["kubernetes"]),
      intelligenceJson: JSON.stringify({
        requiredSkills: ["kubernetes"],
        optionalSkills: [],
      }),
    });
    const clean = scoreJobForCandidate(cleanJob, profile, { now: FIXED_NOW });
    expect(clean.reasons).toContain("Transferable (adjacent): docker -> kubernetes");
    expect(clean.skillsMatch).toBeLessThan(30);

    const lowQualityJob = makeJob({
      qualityScore: 30,
      applyUrl: "",
      intelligenceJson: JSON.stringify({
        requiredSkills: ["react"],
        optionalSkills: [],
        suspicious_fee: true,
      }),
    });
    const penalized = scoreJobForCandidate(lowQualityJob, makeBenchmarkProfile(), {
      now: FIXED_NOW,
    });
    expect(penalized.overallMatch).toBeLessThan(clean.overallMatch + 40);
    expect(penalized.reasons.some((r) => r.includes("Quality warning:"))).toBe(true);
  });
});


function makeIntelligence(raw: Record<string, unknown>): JobIntelligence {
  return {
    requiredSkills: [],
    optionalSkills: [],
    seniority: null,
    summary: "",
    qualitySignals: [],
    geoScope: null,
    eligibleCountries: [],
    functionalArea: null,
    roleConfidence: null,
    expConfidence: null,
    geoConfidence: null,
    raw,
  };
}

describe("classifyJobGeo region restrictions", () => {
  it("does not set restrictedTo to us when eligibleCountries also includes in or eu", () => {
    const job = makeJob({ location: "Remote", descriptionSnippet: "" });
    const intelligence = makeIntelligence({
      eligibleCountries: ["us", "in"],
    });
    const result = classifyJobGeo(job, intelligence);
    expect(result.restrictedTo).toBeNull();
    expect(result.eligibleCountries).toEqual(["us", "in"]);
  });

  it("sets restrictedTo to us for a us-only eligible country", () => {
    const job = makeJob({ location: "Remote", descriptionSnippet: "" });
    const intelligence = makeIntelligence({ eligibleCountries: ["us"] });
    const result = classifyJobGeo(job, intelligence);
    expect(result.restrictedTo).toBe("us");
  });
});

describe("geo text and eligibility detection", () => {
  it("ignores et al and est. mentions for US-only detection", () => {
    const etAl = evaluateJobGeoEligibility({
      location: "Remote",
      title: "Backend Engineer et al.",
    });
    expect(etAl.geoCategory).not.toBe("country_restricted");

    const est = evaluateJobGeoEligibility({
      location: "Remote",
      title: "Backend Engineer est. 2020",
    });
    expect(est.geoCategory).not.toBe("country_restricted");
  });

  it("treats PST timezone phrasing as US-only", () => {
    const result = evaluateJobGeoEligibility({
      location: "Remote",
      title: "Backend Engineer (PST timezone only)",
    });
    expect(result.geoCategory).toBe("country_restricted");
  });

  it("treats US timezones only phrasing as US-only", () => {
    const result = evaluateJobGeoEligibility({
      location: "Remote",
      title: "Backend Engineer (US timezones only)",
    });
    expect(result.geoCategory).toBe("country_restricted");
  });

  it("does not mark Mexico City as country_restricted: MX on mere mention", () => {
    const result = evaluateJobGeoEligibility({
      location: "Remote",
      title: "Backend Engineer in Mexico City",
    });
    expect(result.geoCategory).not.toBe("country_restricted");
  });

  it("marks Mexico City only as country_restricted: MX", () => {
    const result = evaluateJobGeoEligibility({
      location: "Remote",
      title: "Backend Engineer in Mexico City only",
    });
    expect(result.geoCategory).toBe("country_restricted");
  });

  it("no longer treats remote_apac_only as LATAM", () => {
    const result = evaluateJobGeoEligibility({
      location: "Remote",
      title: "Backend (remote_apac_only)",
    });
    expect(result.geoCategory).toBe("region_restricted");
  });

  it("requires full eligibleCountries membership for country_restricted eligibility", () => {
    const result = evaluateJobGeoEligibility(
      {
        location: "Remote",
        title: "Backend Engineer must be located in the us only",
      },
      { country: "US" },
    );
    expect(result.eligibilityStatus).toBe("ineligible");
  });

  it("returns ineligible when targetCountry is in excludedCountries", () => {
    const result = evaluateJobGeoEligibility(
      {
        location: "Remote",
        intelligenceJson: JSON.stringify({
          excludedCountries: ["US"],
        }),
      },
      { country: "US" },
    );
    expect(result.eligibilityStatus).toBe("ineligible");
  });
});

describe("candidateCountry for multi-region profiles", () => {
  it("uses India as candidate country when india is included alongside other regions", () => {
    const job = makeJob({
      location: "Remote",
      workMode: "remote",
      region: "global",
      intelligenceJson: JSON.stringify({ geoScope: "remote_us_only" }),
    });
    const profile = makeBenchmarkProfile({ regions: ["us", "india"] });
    const score = scoreJobForCandidate(job, profile, { now: FIXED_NOW });
    expect(score.geoEligibility).toBe("ineligible");
    expect(score.eligibilityStatus).toBe("ineligible");
  });
});
