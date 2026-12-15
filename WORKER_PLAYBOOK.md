# WORKER_PLAYBOOK.md — Jobot Multi-Agent Delegation & Anti-Slop Manual

Read on-demand before dispatching Herdr workers. Never auto-loaded into every turn.

## 1. Worker Contract & Verification Gate
Every worker prompt MUST include:
1. Exact scope (files/directories owned; explicitly forbid editing `AGENTS.md`, `MEMORY.md`, `design_philosophy.md`, `limits_and_units.md`, `db_schema.sql`).
2. Mandatory local verification before returning:
   - Web tasks: `pnpm --filter @jobot/web typecheck`, `pnpm --filter @jobot/web test`, `pnpm --filter @jobot/web lint`.
   - Scraper tasks: `uv run pytest`, `uv run ruff check .`.
3. Strict single-line output contract:
   `STATUS: [SUCCESS|ERROR] | Touched: [files] | Tests: [PASS|FAIL] | Typecheck: [PASS|FAIL] | Blockers: [none|details]`

## 2. Anti-Slop & High-Risk Checklists (Adapted from pstack)
- **D1 / SQLite Queries**: Always use bound parameters (`?` / Drizzle), never string-interpolated SQL or FTS5 raw user strings without sanitizing FTS5 operators (`"..."` quoting tokens).
- **Cloudflare Workers**: Never destructure `ctx` (`const { waitUntil } = ctx` throws `Illegal invocation`). Never store request data in module globals. Always use `crypto.subtle.timingSafeEqual` for Bearer token checks.
- **React Router 7**: Return plain JSON-serializable objects from `loader`/`action`. Handle invalid URL query params gracefully with safe fallbacks.
- **Python Scrapers**: Always set timeouts (`timeout=15.0`), explicit `User-Agent`, retry only transient 5xx/429 with backoff, sanitize HTML before storing `description_html` (strip `<script>`, `<iframe>`, `on*` attributes).
- **UI Components**: Use semantic CSS tokens only (`bg-surface`, `text-heading`, etc.). Preserve keyboard shortcuts (`j/k/s/h/o/Enter//`). Zero duplicate CTAs.

## 3. Model Selection & Quota Trap Interceptor
- **Primary SWE**: `opencode/deepseek-v4.1-flash-free` (`--kind opencode -- -m opencode/deepseek-v4.1-flash-free --auto`)
- **Fast Fallback**: `opencode/glm-5.3-flash-free`
- **Kilo SWE Fallback**: `kilo/poolside/laguna-s-2.1:free` (with `.kilo/kilo.jsonc` `snapshot: false`)
- **Last Resort**: `gemini-3.8-flash-high` (`--kind agy -- --model gemini-3.8-flash-high --dangerously-skip-permissions`)
- **Stall Triage**: If `--wait` times out (>120–180s), run `herdr agent read <name> --source recent --lines 20`. On `Free usage exceeded` / `retrying in` / `429`, send `esc`, close pane, and failover immediately.

## 4. Learnings Log
- *2026-12-15*: Initialized Jobot governance; adapted SRO playbook for Cloudflare Workers Static Assets + D1 FTS5 + Python `uv` scraper.
