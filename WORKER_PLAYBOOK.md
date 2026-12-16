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
- **OpenCode Top-6 Free Rotation** *(never use paid `experientiallabs/gpt-6-astra` for workers)*:
  1. **Primary SWE**: `opencode/flint-v1.1-free` (`--kind opencode -- -m opencode/flint-v1.1-free --auto`)
  2. **All-Around / Fast 1M**: `opencode/deepseek-v4.1-flash-free`
  3. **Multimodal / UI + Heavy SWE**: `opencode/nemotron-3.5-super-vl-free`
  4. **Fast Loops / Repetitive Edits**: `opencode/muse-ember-1.1-free`
  5. **Ultra-Long 4M Context**: `opencode/subq-savant-1.4-free`
  6. **Multi-File Fallback**: `opencode/mimo-v2.6-flash-free`
- **Kilo Free Rotation** *(with `.kilo/kilo.jsonc` `snapshot: false`; `kilo/deepseek/*` requires Kilo Gateway auth/credits)*:
  1. `kilo/recursive/flint-v1.1:free`
  2. `kilo/z-ai/glm-5.3:free` (`kilo/~z-ai/glm-latest:free`)
  3. `kilo/nvidia/nemotron-3.5-super-vl:free`
  4. `kilo/nvidia/nemotron-3-ultra-550b-a55b:free`
  5. `kilo/nvidia/nemotron-3.5-lightning:free`
  6. `kilo/scaledown/toolcall:free` / `kilo/scaledown/toolcall-fast:free`
- **Last Resort**: `gemini-3.8-flash-high` (`--kind agy -- --model gemini-3.8-flash-high --dangerously-skip-permissions`)
- **Stall Triage**: If `--wait` times out (>120–180s), run `herdr agent read <name> --source recent --lines 20`. On `Free usage exceeded` / `retrying in` / `429` / `You need to sign up to keep going`, send `esc`, close pane, and failover immediately down the rotation.

## 4. Learnings Log
- *2026-12-16*: Verified `kilo models` `:free` lineup (`recursive/flint-v1.1:free`, `z-ai/glm-5.3:free`, `nvidia/nemotron-3.5-super-vl:free`, `nvidia/nemotron-3-ultra-550b-a55b:free`, `nvidia/nemotron-3.5-lightning:free`, `scaledown/toolcall*:free`). `kilo/deepseek/*` has no `:free` tier (requires `kilo auth login` / Kilo Gateway), and anonymous Kilo hits `You need to sign up to keep going` after brief usage.
- *2026-12-16*: Updated worker model rotation to OpenCode's verified Top-6 Free models (`flint-v1.1-free`, `deepseek-v4.1-flash-free`, `nemotron-3.5-super-vl-free`, `muse-ember-1.1-free`, `subq-savant-1.4-free`, `mimo-v2.6-flash-free`), explicitly excluding paid `experientiallabs/gpt-6-astra`.
- *2026-12-15*: Initialized Jobot governance; adapted SRO playbook for Cloudflare Workers Static Assets + D1 FTS5 + Python `uv` scraper.
