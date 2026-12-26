#!/usr/bin/env node
/**
 * Unified verification runner for Jobot.
 *
 * Forces TZ=UTC, then runs (when available):
 *  - D1 migration validator
 *  - web typecheck + lint + vitest
 *  - scraper pytest + ruff
 *
 * Missing subprojects or toolchains are skipped with a warning so this script
 * can still be run piecemeal on machines without every dependency installed.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

process.env.TZ = "UTC";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const webDir = join(repoRoot, "web");
const scraperDir = join(repoRoot, "scraper");
const validator = join(repoRoot, "scripts", "validate-d1-migrations.mjs");

const failures = [];
const skipped = [];

const strict = process.argv.includes("--strict") || process.env.CI === "true";

function commandExists(command) {
  const result = spawnSync(command, ["--version"], { stdio: "ignore" });
  return !result.error && result.status === 0;
}

function run(label, command, args, cwd = repoRoot) {
  console.log(`\n> ${label}`);
  const result = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
    env: { ...process.env, TZ: "UTC" },
  });
  if (result.error) {
    console.error(`FAIL ${label}: ${result.error.message}`);
    failures.push(label);
    return false;
  }
  if (result.status !== 0) {
    console.error(`FAIL ${label}: exited with code ${result.status}`);
    failures.push(label);
    return false;
  }
  console.log(`PASS ${label}`);
  return true;
}

function skip(label, reason) {
  console.warn(`SKIP ${label}: ${reason}`);
  skipped.push(label);
}

if (existsSync(validator) && existsSync(join(repoRoot, "db_schema.sql"))) {
  run("D1 migration validation", process.execPath, [validator]);
} else {
  skip("D1 migration validation", "validator or db_schema.sql not found");
}

if (!existsSync(join(webDir, "package.json"))) {
  skip("web checks", "web/package.json not found");
} else if (!existsSync(join(webDir, "node_modules"))) {
  skip("web checks", "web/node_modules missing (run `pnpm install`)");
} else {
  const packageManager = commandExists("pnpm")
    ? "pnpm"
    : commandExists("npm")
      ? "npm"
      : null;
  if (!packageManager) {
    skip("web checks", "neither pnpm nor npm is installed");
  } else {
    run("web typecheck", packageManager, ["run", "typecheck"], webDir);
    run("web lint", packageManager, ["run", "lint"], webDir);
    if (packageManager === "pnpm") {
      run("web vitest", "pnpm", ["exec", "vitest", "run"], webDir);
    } else {
      run("web vitest", "npx", ["--no-install", "vitest", "run"], webDir);
    }
  }
}

if (!existsSync(join(scraperDir, "pyproject.toml"))) {
  skip("scraper checks", "scraper/pyproject.toml not found");
} else if (!commandExists("uv")) {
  skip("scraper checks", "uv is not installed");
} else {
  run("scraper pytest", "uv", ["run", "pytest"], scraperDir);
  run("scraper ruff", "uv", ["run", "ruff", "check", "."], scraperDir);
}

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed: ${failures.join(", ")}`);
  process.exit(1);
}

if (strict && skipped.length > 0) {
  console.error(`\n${skipped.length} check(s) skipped in strict mode:`);
  for (const label of skipped) {
    console.error(`  - ${label}`);
  }
  process.exit(1);
}

const skippedNote =
  skipped.length > 0 ? ` (skipped: ${skipped.join(", ")})` : "";
console.log(`\nAll available checks passed${skippedNote}`);
