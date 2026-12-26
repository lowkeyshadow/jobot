import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { SQL } from "drizzle-orm";
import { SQLiteAsyncDialect } from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vitest";
import { queryJobs, type Database } from "../db/queries";
import type { JobsQueryInput, SortOrder } from "../lib/validation";

const APP_DIR = fileURLToPath(new URL("..", import.meta.url));

function walk(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "tests" || entry === "node_modules") {
      continue;
    }
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      files.push(...walk(full));
    } else if (/\.(ts|tsx|js|jsx)$/.test(entry)) {
      files.push(full);
    }
  }
  return files;
}

const SOURCE_FILES = walk(APP_DIR);

function read(file: string): string {
  return readFileSync(file, "utf8");
}

describe("zero redundancy and semantic tokens", () => {
  it("bans default Tailwind gray/zinc/slate/neutral palettes", () => {
    const banned = /\b(?:gray|zinc|slate|neutral)-\d{2,3}\b/g;
    const violations: string[] = [];

    for (const file of SOURCE_FILES) {
      const matches = read(file).match(banned);
      if (matches) {
        violations.push(
          `${relative(APP_DIR, file)}: ${Array.from(new Set(matches)).join(", ")}`,
        );
      }
    }

    expect(violations).toEqual([]);
  });

  it("bans raw hex, color functions, and white/black utilities in TSX components/routes", () => {
    const tsxFiles = SOURCE_FILES.filter(
      (file) =>
        file.endsWith(".tsx") &&
        (file.includes(join(APP_DIR, "components")) ||
          file.includes(join(APP_DIR, "routes"))),
    );
    const banned =
      /(?<![A-Za-z0-9_/-])#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b|\b(?:rgb|rgba|hsl|oklch)\(|\b(?:bg|text)-(?:white|black)\b/g;
    const violations: string[] = [];

    for (const file of tsxFiles) {
      const lines = read(file).split(/\r?\n/);
      lines.forEach((line, index) => {
        const matches = line.match(banned);
        if (matches) {
          violations.push(
            `${relative(APP_DIR, file)}:${index + 1}: ${Array.from(new Set(matches)).join(", ")}`,
          );
        }
      });
    }

    expect(violations).toEqual([]);
  });

  it("renders each canonical action label exactly once", () => {
    const componentFiles = SOURCE_FILES.filter(
      (file) =>
        file.includes(`${join(APP_DIR, "components")}`) ||
        file.includes(`${join(APP_DIR, "routes")}`),
    );
    const source = componentFiles.map(read).join("\n");

    const count = (label: string) => source.split(label).length - 1;

    expect(count("Reset filters")).toBe(1);
    expect(count("Save Radar")).toBe(1);
    expect(count("Clear hidden")).toBe(1);
  });

  it("suppresses the toolbar reset while the empty state owns it", () => {
    const home = read(join(APP_DIR, "routes", "home.tsx"));

    expect(home).toContain("showReset={showFilterReset}");
    expect(home).toContain("showFilterReset");
    expect(home).toContain("visibleJobs.length === 0");
    expect(home).toContain("<ResetFiltersButton");
  });

  it("keeps the keyboard command surface wired", () => {
    const home = read(join(APP_DIR, "routes", "home.tsx"));

    expect(home).toContain('key === "j"');
    expect(home).toContain('key === "k"');
    expect(home).toContain('key === "s"');
    expect(home).toContain('key === "h"');
    expect(home).toContain('key === "o"');
    expect(home).toContain('key === "Enter"');
    expect(home).toContain('key === "/"');
    expect(home).toContain("event.metaKey || event.ctrlKey");
  });

  it("wires experience filter and clarified region labels without duplicating badges on unspecified", () => {
    const filterBar = read(join(APP_DIR, "components", "FilterBar.tsx"));
    const jobList = read(join(APP_DIR, "components", "JobList.tsx"));
    const inspector = read(join(APP_DIR, "components", "JobDetailInspector.tsx"));

    expect(filterBar).toContain('name="exp"');
    expect(filterBar).toContain("Any experience");
    expect(filterBar).toContain("Anywhere (Global)");
    expect(filterBar).toContain("India (IST)");
    expect(filterBar).toContain("US / N. America (PST-EST)");
    expect(filterBar).toContain("EU / UK / EMEA (CET/GMT)");
    expect(jobList).toContain('experienceLevel !== "unspecified"');
    expect(inspector).toContain('experienceLevel !== "unspecified"');
  });

  describe("remote-first job ordering", () => {
    const whereCalls: unknown[] = [];
    const orderByCalls: unknown[][] = [];
    const chain = {
      where: (clause: unknown) => {
        whereCalls.push(clause);
        return chain;
      },
      orderBy: (...args: unknown[]) => {
        orderByCalls.push(args);
        return chain;
      },
      limit: () => chain,
      offset: () => chain,
    };
    const mockDb = {
      select: () => ({
        from: () => chain,
      }),
    } as unknown as Database;

    const dialect = new SQLiteAsyncDialect();

    function renderSql(value: unknown): string {
      return dialect.sqlToQuery(value as SQL).sql;
    }

    async function run(
      sort: SortOrder,
      overrides: Partial<JobsQueryInput> = {},
    ): Promise<unknown[][]> {
      whereCalls.length = 0;
      orderByCalls.length = 0;
      const input: JobsQueryInput = {
        q: undefined,
        mode: undefined,
        modes: undefined,
        role: undefined,
        roles: undefined,
        region: undefined,
        regions: undefined,
        exp: undefined,
        exps: undefined,
        source: undefined,
        sources: undefined,
        tags: [],
        excludeTags: [],
        tagMode: "all",
        days: undefined,
        salaryOnly: false,
        minSalary: undefined,
        sort,
        page: 1,
        pageSize: 25,
        ...overrides,
      };
      await queryJobs(mockDb, input);
      return orderByCalls.map((call) => [...call]);
    }

    it("filters by experience_level when exp is provided", async () => {
      await run("newest", { exp: "entry" });
      expect(whereCalls.length).toBeGreaterThan(0);
      const rendered = dialect.sqlToQuery(whereCalls[0] as SQL);
      expect(rendered.sql).toContain("experience_level");
      expect(rendered.params).toContain("entry");
    });

    it("groups beginner exp into an IN clause over internship and fresher tiers", async () => {
      await run("newest", { exp: "beginner" });
      expect(whereCalls.length).toBeGreaterThan(0);
      const rendered = dialect.sqlToQuery(whereCalls[0] as SQL);
      expect(rendered.sql).toContain("experience_level");
      expect(rendered.sql).toContain("in (");
      expect(rendered.params).toEqual(
        expect.arrayContaining(["internship", "fresher"]),
      );
      expect(rendered.params).not.toContain("entry");
      expect(rendered.params).not.toContain("junior_mid");
    });

    it("sorts remote_first with remote tier first, then posted_at desc, id desc", async () => {
      const calls = await run("remote_first");
      expect(calls).toHaveLength(1);
      expect(calls[0]).toHaveLength(3);
      const joined = calls[0].map(renderSql).join(" ");
      expect(joined).toContain("CASE");
      expect(joined).toContain("jobs.work_mode");
      expect(joined).toContain("WHEN 'remote' THEN 0");
      expect(joined).toContain("WHEN 'hybrid' THEN 1");
      expect(joined).toContain("WHEN 'unknown' THEN 2");
      expect(joined).toContain("ELSE 3 END");
    });

    it("sorts newest by posted_at desc, id desc without the remote tier case", async () => {
      const calls = await run("newest");
      expect(calls).toHaveLength(1);
      expect(calls[0]).toHaveLength(2);
      const joined = calls[0].map(renderSql).join(" ");
      expect(joined).not.toContain("CASE");
    });
  });
});
