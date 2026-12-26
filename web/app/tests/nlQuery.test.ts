import { describe, expect, it } from "vitest";
import {
  applyNaturalLanguageQuery,
  parseNaturalLanguageQuery,
} from "../lib/nlQuery";
import { parseJobsQuery } from "../lib/validation";

describe("parseNaturalLanguageQuery", () => {
  it("parses the final-year CSE student benchmark query", () => {
    const result = parseNaturalLanguageQuery(
      "Find remote full-stack internships in India suitable for a final-year CSE student who knows React, TypeScript and Node.js",
    );

    expect(result.filters.mode).toBe("remote");
    expect(result.filters.role).toBe("fullstack");
    expect(result.filters.exp).toBe("internship");
    expect(result.filters.region).toBe("india");
    expect(result.extractedSkills).toEqual(
      expect.arrayContaining(["react", "typescript", "nodejs"]),
    );
    expect(result.extractedSkills).toHaveLength(3);
    expect(result.filters.tags).toEqual(
      expect.arrayContaining(["react", "typescript", "nodejs"]),
    );
    expect(result.extractedLocations).toEqual([]);
    expect(result.explanation).toContain("mode=remote");
    expect(result.explanation).toContain("region=india");
  });

  it("maps fresher phrases separately from entry and internship", () => {
    expect(parseNaturalLanguageQuery("fresher jobs").filters.exp).toBe("fresher");
    expect(parseNaturalLanguageQuery("0 years experience").filters.exp).toBe(
      "fresher",
    );
    expect(parseNaturalLanguageQuery("no experience required").filters.exp).toBe(
      "fresher",
    );
    expect(parseNaturalLanguageQuery("new grad roles").filters.exp).toBe(
      "fresher",
    );
    expect(parseNaturalLanguageQuery("intern roles").filters.exp).toBe(
      "internship",
    );
    expect(parseNaturalLanguageQuery("entry level jobs").filters.exp).toBe(
      "entry",
    );
    expect(parseNaturalLanguageQuery("0-1 years experience").filters.exp).toBe(
      "entry",
    );
    expect(parseNaturalLanguageQuery("1 year experience").filters.exp).toBe(
      "entry",
    );
    expect(
      parseNaturalLanguageQuery("internship and fresher roles").filters.exp,
    ).toBe("beginner");
  });

  it("supports Dehradun and Rishikesh with remote India internships", () => {
    const dehradun = parseNaturalLanguageQuery(
      "Remote internships in Dehradun for React developers",
    );
    expect(dehradun.filters.mode).toBe("remote");
    expect(dehradun.filters.exp).toBe("internship");
    expect(dehradun.filters.region).toBe("india");
    expect(dehradun.extractedLocations).toEqual(["Dehradun"]);
    expect(dehradun.filters.tags).toContain("react");

    const rishikesh = parseNaturalLanguageQuery(
      "entry level backend jobs in Rishikesh",
    );
    expect(rishikesh.filters.exp).toBe("entry");
    expect(rishikesh.filters.role).toBe("backend");
    expect(rishikesh.filters.region).toBe("india");
    expect(rishikesh.extractedLocations).toEqual(["Rishikesh"]);

    const both = parseNaturalLanguageQuery(
      "remote full stack internships in Dehradun and Rishikesh",
    );
    expect(both.filters.mode).toBe("remote");
    expect(both.filters.role).toBe("fullstack");
    expect(both.filters.region).toBe("india");
    expect(both.extractedLocations).toEqual(
      expect.arrayContaining(["Dehradun", "Rishikesh"]),
    );
  });

  it("detects Indian metro cities and Bangalore frontend roles", () => {
    const result = parseNaturalLanguageQuery(
      "frontend React roles in Bangalore",
    );
    expect(result.filters.role).toBe("frontend");
    expect(result.filters.region).toBe("india");
    expect(result.extractedLocations).toEqual(["Bangalore"]);
    expect(result.filters.tags).toContain("react");
  });

  it("parses hybrid infrastructure roles in Europe", () => {
    const result = parseNaturalLanguageQuery(
      "hybrid devops engineer jobs in London with Docker and Kubernetes",
    );
    expect(result.filters.mode).toBe("hybrid");
    expect(result.filters.role).toBe("devops");
    expect(result.filters.region).toBe("eu");
    expect(result.extractedLocations).toEqual(["London"]);
    expect(result.filters.tags).toEqual(
      expect.arrayContaining(["docker", "kubernetes"]),
    );
  });

  it("expands MERN stack into fullstack role and core skills", () => {
    const result = parseNaturalLanguageQuery("MERN stack internship");
    expect(result.filters.role).toBe("fullstack");
    expect(result.filters.exp).toBe("internship");
    expect(result.filters.tags).toEqual(
      expect.arrayContaining(["mongodb", "express", "react", "nodejs"]),
    );
  });

  it("parses freshness windows and salary filters", () => {
    const result = parseNaturalLanguageQuery(
      "backend jobs posted this week with salary only",
    );
    expect(result.filters.role).toBe("backend");
    expect(result.filters.days).toBe(7);
    expect(result.filters.salaryOnly).toBe(true);
  });

  it("does not mistake non-skill words for skills", () => {
    const result = parseNaturalLanguageQuery(
      "remote internships in India for a final-year student",
    );
    expect(result.extractedSkills).toEqual([]);
    expect(result.filters.tags).toBeUndefined();
    expect(result.filters.mode).toBe("remote");
    expect(result.filters.exp).toBe("internship");
    expect(result.filters.region).toBe("india");
  });

  it("maps India queries to confirmed India eligibility", () => {
    const result = parseNaturalLanguageQuery(
      "remote backend internships in India",
    );
    expect(result.filters.region).toBe("india");
    expect(result.filters.eligibleCountry).toBe("IN");
    expect(result.filters.geoMode).toBe("confirmed");
  });

  it("excludes nothing when descriptions or skills are missing", () => {
    const result = parseNaturalLanguageQuery("react developer");
    expect(result.filters.tags).toEqual(expect.arrayContaining(["react"]));
    expect(result.filters.tagMode).toBe("any");
  });

  it("handles empty or meaningless input deterministically", () => {
    const empty = parseNaturalLanguageQuery("");
    expect(empty.filters).toEqual({});
    expect(empty.extractedSkills).toEqual([]);
    expect(empty.extractedLocations).toEqual([]);
    expect(empty.explanation).toBe("No query provided");

    const noise = parseNaturalLanguageQuery("hello there");
    expect(noise.filters).toEqual({});
    expect(noise.explanation).toBe("No filters recognized");
  });
});

describe("applyNaturalLanguageQuery", () => {
  it("forwards eligibleCountry and geoMode from parsed India query", () => {
    const input = parseJobsQuery(
      new URLSearchParams("nl=1&q=remote+backend+internships+in+India"),
    );
    const applied = applyNaturalLanguageQuery(input);

    expect(applied.input.region).toBe("india");
    expect(applied.input.eligibleCountry).toBe("IN");
    expect(applied.input.geoMode).toBe("confirmed");
    expect(applied.parsedQuery.rawQuery).toBe(
      "remote backend internships in India",
    );
  });

  it("respects explicit user overrides for eligibleCountry and geoMode", () => {
    const input = parseJobsQuery(
      new URLSearchParams(
        "nl=1&q=remote+backend+in+India&eligible_country=US&geo_mode=include_uncertain",
      ),
    );
    const applied = applyNaturalLanguageQuery(input);

    expect(applied.input.eligibleCountry).toBe("US");
    expect(applied.input.geoMode).toBe("include_uncertain");
  });

  it("preserves q when no structured filters are recognized", () => {
    const input = parseJobsQuery(new URLSearchParams("nl=1&q=acme+corp"));
    const applied = applyNaturalLanguageQuery(input);

    expect(applied.input.q).toBe("acme corp");
    expect(applied.parsedQuery.rawQuery).toBe("acme corp");
  });
});
