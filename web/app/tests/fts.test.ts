import { describe, expect, it } from "vitest";
import { sanitizeFtsQuery, tokenizeForFts } from "../lib/fts";

describe("sanitizeFtsQuery", () => {
  it("returns an empty expression for empty input", () => {
    expect(sanitizeFtsQuery("")).toBe("");
    expect(sanitizeFtsQuery("   ")).toBe("");
    expect(sanitizeFtsQuery(null)).toBe("");
    expect(sanitizeFtsQuery(undefined)).toBe("");
  });

  it("quotes every token and joins with AND", () => {
    expect(sanitizeFtsQuery("React TypeScript")).toBe(
      '"React" AND "TypeScript"',
    );
  });

  it("drops FTS5 boolean operators", () => {
    expect(sanitizeFtsQuery("react OR typescript NOT vue NEAR rust")).toBe(
      '"react" AND "typescript" AND "vue" AND "rust"',
    );
  });

  it("neutralizes quotes, parentheses, and column filters", () => {
    expect(sanitizeFtsQuery('title:react OR "senior"')).toBe(
      '"title" AND "react" AND "senior"',
    );
    expect(sanitizeFtsQuery('foo" OR "bar')).toBe('"foo" AND "bar"');
  });

  it("keeps safe technical tokens such as c++, c#, and node.js", () => {
    expect(sanitizeFtsQuery("c++ c# node.js")).toBe(
      '"c++" AND "c#" AND "node.js"',
    );
  });

  it("strips leading and trailing dots and hyphens", () => {
    expect(sanitizeFtsQuery("--rust-- ...go...")).toBe('"rust" AND "go"');
  });

  it("drops punctuation-only input", () => {
    expect(sanitizeFtsQuery("--- ... ***")).toBe("");
  });

  it("drops tokens longer than the hard limit", () => {
    expect(sanitizeFtsQuery(`${"a".repeat(65)} rust`)).toBe('"rust"');
  });

  it("caps the number of tokens", () => {
    const input = Array.from({ length: 20 }, (_, index) => `token${index}`).join(
      " ",
    );
    const result = sanitizeFtsQuery(input);
    expect(result.split(" AND ")).toHaveLength(12);
  });

  it("strips control characters", () => {
    expect(sanitizeFtsQuery("react\u0000\u001fengineer")).toBe(
      '"react" AND "engineer"',
    );
  });
});

describe("tokenizeForFts", () => {
  it("round-trips sanitized tokens", () => {
    expect(tokenizeForFts("React TypeScript")).toEqual([
      "React",
      "TypeScript",
    ]);
  });

  it("returns no tokens for empty input", () => {
    expect(tokenizeForFts(" OR ")).toEqual([]);
  });
});
