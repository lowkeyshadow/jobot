import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const MIGRATION_PATHS = [
  "0001_initial_schema.sql",
  "0002_experience_level.sql",
  "0003_users_auth.sql",
  "0004_user_interests.sql",
  "0005_mcp_oauth.sql",
  "0006_ingest_efficiency.sql",
  "0007_perf_indexes.sql",
  "0008_r2_descriptions.sql",
  "0009_interest_exclusions.sql",
  "0010_intelligence_foundation.sql",
  "0011_skill_proficiency_and_learning.sql",
  "0012_perf_snapshots_and_geo_salary.sql",
  "0013_active_source_index.sql",
].map((name) =>
  fileURLToPath(new URL(`../../migrations/${name}`, import.meta.url)),
);

export interface D1Mock {
  d1: D1Database;
  raw: DatabaseSync;
  prepareCount: () => number;
  preparedSqls: string[];
  batchSizes: number[];
  close: () => void;
}

class MockPreparedStatement {
  constructor(
    private readonly db: DatabaseSync,
    readonly sql: string,
    private readonly params: unknown[] = [],
    private readonly counter: { value: number },
  ) {}

  bind(...params: unknown[]): MockPreparedStatement {
    return new MockPreparedStatement(
      this.db,
      this.sql,
      params,
      this.counter,
    );
  }

  private statement() {
    this.counter.value += 1;
    return this.db.prepare(this.sql);
  }

  async all(): Promise<{ results: Record<string, unknown>[]; success: true }> {
    const results = this.statement().all(...(this.params as never[])) as Record<
      string,
      unknown
    >[];
    return { results, success: true };
  }

  async run(): Promise<{
    results: Record<string, unknown>[];
    success: true;
    meta: { changes: number; last_row_id: number };
  }> {
    const result = this.statement().run(...(this.params as never[]));
    return {
      results: [],
      success: true,
      meta: {
        changes: Number(result.changes),
        last_row_id: Number(result.lastInsertRowid),
      },
    };
  }

  async raw(): Promise<unknown[][]> {
    this.counter.value += 1;
    const statement = this.statementWithArrays();
    return statement.all(...(this.params as never[])) as unknown as unknown[][];
  }

  private statementWithArrays() {
    const statement = this.db.prepare(this.sql);
    statement.setReturnArrays(true);
    return statement;
  }

  async first(): Promise<Record<string, unknown> | null> {
    const rows = this.statement().all(...(this.params as never[])) as Record<
      string,
      unknown
    >[];
    return rows[0] ?? null;
  }
}

export function createD1Mock(): D1Mock {
  const raw = new DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys = ON;");
  for (const migrationPath of MIGRATION_PATHS) {
    raw.exec(readFileSync(migrationPath, "utf8"));
  }

  const counter = { value: 0 };
  const preparedSqls: string[] = [];
  const batchSizes: number[] = [];

  const d1 = {
    prepare(sql: string) {
      preparedSqls.push(sql);
      return new MockPreparedStatement(raw, sql, [], counter);
    },
    async batch(statements: MockPreparedStatement[]) {
      batchSizes.push(statements.length);
      const results = [];
      for (const statement of statements) {
        if (/^\s*(SELECT|WITH)\b/i.test(statement.sql)) {
          const { results: rows } = await statement.all();
          results.push({
            results: rows,
            success: true,
            meta: { rows_written: 0, changes: 0 },
          });
        } else {
          const { meta } = await statement.run();
          results.push({
            results: [],
            success: true,
            meta: {
              rows_written: meta.changes,
              changes: meta.changes,
              last_row_id: meta.last_row_id,
            },
          });
        }
      }
      return results;
    },
    async exec(sql: string) {
      raw.exec(sql);
      return { count: 0, duration: 0 };
    },
  } as unknown as D1Database;

  return {
    d1,
    raw,
    prepareCount: () => counter.value,
    preparedSqls,
    batchSizes,
    close: () => raw.close(),
  };
}
