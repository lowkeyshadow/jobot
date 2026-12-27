#!/usr/bin/env node
/**
 * Validate Cloudflare D1 migrations for Jobot.
 *
 * Checks:
 *  1. web/migrations/*.sql follow sequential NNNN_name.sql ordering.
 *  2. Every DROP statement uses IF EXISTS.
 *  3. Required tables and indexes are present.
 *  4. Migrations stay in parity with db_schema.sql.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const migrationsDir = join(repoRoot, "web", "migrations");
const schemaPath = join(repoRoot, "db_schema.sql");

const REQUIRED_TABLES = [
  "jobs",
  "jobs_fts",
  "sources",
  "ingest_runs",
  "users",
  "oauth_accounts",
  "sessions",
  "user_radars",
  "user_job_states",
  "user_interests",
  "user_api_keys",
  "oauth_clients",
  "oauth_pending_requests",
  "oauth_authorization_codes",
  "oauth_access_tokens",
  "candidate_profiles",
  "job_applications",
  "job_feedback",
  "facet_snapshots",
];
const REQUIRED_INDEXES = [
  "idx_jobs_active_posted",
  "idx_jobs_active_mode_posted",
  "idx_jobs_active_role_posted",
  "idx_jobs_active_region_posted",
  "idx_jobs_active_exp_posted",
  "idx_jobs_source_active",
  "idx_jobs_last_seen",
  "idx_jobs_active_first_seen",
  "idx_jobs_active_remote_first",
  "idx_jobs_company_lower_first_seen",
  "idx_jobs_active_company_slug_lower",
  "idx_ingest_runs_started",
  "idx_oauth_accounts_user",
  "idx_sessions_user",
  "idx_sessions_expires",
  "idx_user_radars_user",
  "idx_user_job_states_user_state",
  "idx_user_api_keys_user",
  "idx_oauth_pending_expires",
  "idx_oauth_codes_expires",
  "idx_oauth_tokens_user",
  "idx_oauth_tokens_prev_refresh",
  "idx_jobs_active_canonical",
  "idx_jobs_active_quality_posted",
  "idx_candidate_profiles_user",
  "idx_job_applications_user_stage",
  "idx_job_feedback_user",
  "idx_jobs_active_geo_posted",
  "idx_jobs_active_salary_usd",
  "idx_jobs_active_source",
];

const errors = [];
const fail = (message) => errors.push(message);

const stripComments = (sql) => sql.replace(/--[^\n]*/g, "");

function splitTopLevel(body) {
  const parts = [];
  let depth = 0;
  let current = "";
  for (const char of body) {
    if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    if (char === "," && depth === 0) {
      parts.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  if (current.trim()) parts.push(current);
  return parts;
}

function extractColumns(body) {
  const columns = [];
  for (const part of splitTopLevel(body)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (/^(CONSTRAINT|PRIMARY\s+KEY|UNIQUE|CHECK|FOREIGN\s+KEY)\b/i.test(trimmed)) {
      continue;
    }
    const match = trimmed.match(/^(\w+)/);
    if (match) columns.push(match[1]);
  }
  return columns;
}

function extractTables(sql) {
  const tables = new Map();
  const stripped = stripComments(sql);
  const re =
    /CREATE\s+(?:VIRTUAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(\w+)(?:\s+USING\s+\w+)?\s*\(([\s\S]*?)\)\s*;/gi;
  let match;
  while ((match = re.exec(stripped)) !== null) {
    tables.set(match[1], extractColumns(match[2]));
  }
  const alterRe =
    /ALTER\s+TABLE\s+(\w+)\s+ADD\s+(?:COLUMN\s+)?(\w+)\b[^;]*;/gi;
  let alterMatch;
  while ((alterMatch = alterRe.exec(stripped)) !== null) {
    const tableCols = tables.get(alterMatch[1]);
    if (tableCols && !tableCols.includes(alterMatch[2])) {
      tableCols.push(alterMatch[2]);
    }
  }
  return tables;
}

function extractIndexes(sql) {
  const indexes = new Set();
  const re =
    /(CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?|DROP\s+INDEX\s+(?:IF\s+EXISTS\s+)?)(\w+)/gi;
  let match;
  while ((match = re.exec(stripComments(sql))) !== null) {
    if (match[1].toUpperCase().startsWith("DROP")) {
      indexes.delete(match[2]);
    } else {
      indexes.add(match[2]);
    }
  }
  return indexes;
}

function extractTriggers(sql) {
  const triggers = new Set();
  const re =
    /(CREATE\s+TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?|(DROP\s+TRIGGER\s+(?:IF\s+EXISTS\s+)?))(\w+)/gi;
  let match;
  while ((match = re.exec(stripComments(sql))) !== null) {
    if (match[1].toUpperCase().startsWith("DROP")) {
      triggers.delete(match[2]);
    } else {
      triggers.add(match[2]);
    }
  }
  return triggers;
}

function checkDropStatements(file, sql) {
  const re = /\bDROP\s+(TABLE|INDEX|TRIGGER|VIEW)\s+(IF\s+EXISTS\s+)?/gi;
  let match;
  while ((match = re.exec(stripComments(sql))) !== null) {
    if (!match[2]) {
      fail(`${file}: DROP ${match[1].toUpperCase()} must use IF EXISTS`);
    }
  }
}

function compareSets(kind, expected, actual) {
  for (const name of expected) {
    if (!actual.has(name)) {
      fail(`db_schema.sql ${kind} "${name}" is missing from migrations`);
    }
  }
  for (const name of actual) {
    if (!expected.has(name)) {
      fail(`migration ${kind} "${name}" is missing from db_schema.sql`);
    }
  }
}

if (!existsSync(migrationsDir)) {
  fail(`Missing migrations directory: ${migrationsDir}`);
}

let files = [];
if (existsSync(migrationsDir)) {
  files = readdirSync(migrationsDir)
    .filter((file) => file.endsWith(".sql"))
    .sort();
  if (files.length === 0) {
    fail("No .sql migrations found in web/migrations");
  }
}

const parsed = [];
const seenNumbers = new Set();
for (const file of files) {
  const nameMatch = file.match(/^(\d{4})_([a-z0-9_]+)\.sql$/i);
  if (!nameMatch) {
    fail(`${file}: filename must match NNNN_name.sql (e.g. 0001_initial_schema.sql)`);
    continue;
  }
  const number = Number.parseInt(nameMatch[1], 10);
  if (seenNumbers.has(number)) {
    fail(`Duplicate migration number ${nameMatch[1]} (${file})`);
  }
  seenNumbers.add(number);

  const sql = readFileSync(join(migrationsDir, file), "utf8");
  checkDropStatements(file, sql);
  parsed.push({ file, number, sql });
}

parsed.sort((a, b) => a.number - b.number);
parsed.forEach((migration, index) => {
  const expected = index + 1;
  if (migration.number !== expected) {
    fail(
      `${migration.file}: expected migration ${String(expected).padStart(4, "0")}, ` +
        `found ${String(migration.number).padStart(4, "0")}`,
    );
  }
});

const combinedSql = parsed.map((migration) => migration.sql).join("\n");
const migrationTables = extractTables(combinedSql);
const migrationIndexes = extractIndexes(combinedSql);
const migrationTriggers = extractTriggers(combinedSql);

for (const table of REQUIRED_TABLES) {
  if (!migrationTables.has(table)) {
    fail(`Missing required table in migrations: ${table}`);
  }
}
for (const index of REQUIRED_INDEXES) {
  if (!migrationIndexes.has(index)) {
    fail(`Missing required index in migrations: ${index}`);
  }
}

if (!existsSync(schemaPath)) {
  fail(`Missing canonical schema: ${schemaPath}`);
} else {
  const schemaSql = readFileSync(schemaPath, "utf8");
  const schemaTables = extractTables(schemaSql);
  const schemaIndexes = extractIndexes(schemaSql);
  const schemaTriggers = extractTriggers(schemaSql);

  compareSets("table", new Set(schemaTables.keys()), new Set(migrationTables.keys()));
  compareSets("index", schemaIndexes, migrationIndexes);
  compareSets("trigger", schemaTriggers, migrationTriggers);

  for (const [table, schemaColumns] of schemaTables) {
    if (!migrationTables.has(table)) continue;
    const migrationColumns = migrationTables.get(table);
    if (schemaColumns.join(",") !== migrationColumns.join(",")) {
      fail(
        `Column mismatch for table ${table} between db_schema.sql and migrations: ` +
          `schema=[${schemaColumns.join(", ")}] migrations=[${migrationColumns.join(", ")}]`,
      );
    }
  }
}

if (errors.length > 0) {
  console.error(`\nD1 migration validation failed (${errors.length} issue(s)):\n`);
  for (const error of errors) {
    console.error(`  - ${error}`);
  }
  process.exit(1);
}

console.log(
  `D1 migrations valid: ${parsed.length} file(s), ${migrationTables.size} table(s), ` +
    `${migrationIndexes.size} index(es); parity with db_schema.sql confirmed.`,
);
