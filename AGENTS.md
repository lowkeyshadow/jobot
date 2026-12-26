# AGENTS.md — Jobot Project Contract

This file is auto-loaded at session start. Keep it concise and focused on **Jobot** (`React Router 7 + Cloudflare Workers + D1 + Python ATS Scraper`).

## 1. Single Sources of Truth (Master-Only Edits)
Sub-workers must **NEVER** edit these canonical documents; only the Root Master session may update them after verifying code and schemas:
- `AGENTS.md` — Project governance, environments, and verification gates.
- `MEMORY.md` — Compact durable project facts, IDs, and gotchas (<150 lines).
- `WORKER_PLAYBOOK.md` — On-demand multi-agent prompt recipes & learnings log.
- `design_philosophy.md` — UI/UX tokens, keyboard navigation, and Zero Redundancy rules.
- `limits_and_units.md` — Cloudflare Free Tier, D1 scan/write budgets, and GitHub Actions limits.
- `db_schema.sql` — Canonical D1 SQLite + FTS5 schema (must match `web/migrations/`).

## 2. Architecture & Environment Boundaries
- **Web App (`web/`)**: React Router 7 + `@cloudflare/vite-plugin` deployed as a single **Cloudflare Worker with Static Assets** (`web/wrangler.jsonc`).
- **Database**: Cloudflare D1 (`DB` binding) with Drizzle ORM + SQLite FTS5 (`jobs_fts`). Never use full-table `LIKE '%...%'` scans on `jobs`; route keyword queries through `jobs_fts` and indexed columns (`is_active`, `posted_at`, `work_mode`, `role_category`, `region`).
- **Scraper (`scraper/`)**: Python 3.12 (`uv` + `httpx` + `beautifulsoup4` + `feedparser` + `pydantic`) running in GitHub Actions, triggered nightly by Cloudflare Worker `scheduled()` via `workflow_dispatch`.
- **Delta Sync Invariant**: Scraper must fetch active hashes from `/api/ingest/state` and push only new/changed/expired postings to `/api/ingest` (using `crypto.subtle.timingSafeEqual` Bearer auth).

## 3. Non-Negotiable Engineering Rules
- **D1 Migrations (`web/migrations/`)**: Forward-only `NNNN_name.sql` files. Always use `IF NOT EXISTS` / `DROP TRIGGER IF EXISTS` / `DROP INDEX IF EXISTS`. Keep `db_schema.sql` in lockstep.
- **Workers Best Practices**:
  - Never store request-scoped state in module-level globals.
  - Every Promise must be `await`ed, `return`ed, or passed to `ctx.waitUntil()`.
  - Use `crypto.subtle.timingSafeEqual` for secret comparison (`INGEST_SECRET`).
  - Run `wrangler types` after any `wrangler.jsonc` binding change.
- **UI/UX Invariants**: Zero hardcoded Tailwind `gray-*/zinc-*/slate-*` classes. Use semantic CSS variables from `web/app/app.css`. Enforce single-trigger Zero Redundancy via `zeroRedundancy.test.ts`.
- **Verification Gate**: All changes must pass `pnpm test` (runs `TZ=UTC` Vitest, React Router typegen + `tsc`, D1 migration validator, ESLint, and Python `pytest` + `ruff`).
- **Git Workflow**: Make clean, atomic Conventional Commits locally after verified changes; **never** run `git push` unless explicitly instructed by the user.
