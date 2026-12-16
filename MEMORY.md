# MEMORY.md — Jobot Durable Facts & Gotchas (Cap <150 lines)

## Stack & Hosting
- **Web**: React Router 7 + `@cloudflare/vite-plugin` on **Cloudflare Workers + Static Assets** (`web/wrangler.jsonc`), NOT Next.js/Vercel or legacy Pages.
- **Database**: Cloudflare D1 (`DB` binding, Drizzle ORM + SQLite FTS5 `jobs_fts`), NOT Supabase or raw GitHub `jobs.json`.
- **Scraper**: Python 3.12 (`uv`) in `scraper/`, run daily in GitHub Actions on a **public repo** (`.github/workflows/scrape.yml`).
- **Nightly Trigger**: Worker `scheduled()` (`15 20 * * *` UTC) calls GitHub `workflow_dispatch` to bypass GitHub's 60-day `on: schedule` pause.
- **Unknown Startup & YC Discovery**: `yc-oss/api` (`hiring.json` + rotating ATS probing) + Hacker News "Who is hiring?" (`hn.algolia.com`) discover early-stage startups without manual company lists, plus weekly `jobot-discover` (`.github/workflows/discover.yml`) commits verified boards from YC, HN, and SimplifyJobs into `scraper/discovered_sources.json` (auto-merged by `load_sources()`).
- **Remote-First Priority**: `remote` jobs always sort at the top by default (`remote` -> `hybrid` -> `unknown` -> `onsite`, newest-first within each tier).

## Infra & Repo
- **GitHub**: `git@github.com:lowky-shadow/jobot.git` (`main` branch, `--object-format=sha256`).
- **Cloudflare D1**: `jobot-db` (`57a0d44e-6a5a-4258-a07b-ec8da8b039da`, region `APAC`).

## Commands
- `pnpm test` — Unified `TZ=UTC` verification (migration check, web typecheck/lint/vitest, python pytest).
- `pnpm --filter @jobot/web dev` — Local RR7 + Cloudflare Workers + D1 dev server.
- `cd scraper && uv run pytest` — Run Python scraper unit tests.

## Critical Quirks & Guardrails
- **D1 5M Row Scan Cap**: FTS5 query strings MUST escape special characters (wrap sanitized tokens in double quotes) and filter queries MUST hit indexed columns (`is_active`, `posted_at`, `work_mode`, `role_category`, `region`).
- **SQLite FTS5 External Content**: `jobs` uses implicit `rowid` with `TEXT PRIMARY KEY`; `jobs_fts` uses `content='jobs', content_rowid='rowid'`.
- **Attribution & Original Post Link**: Every job MUST keep both `apply_url` (direct ATS/company link) and `source_url` (original post link, e.g. RemoteOK, WWR, HN comment) rendered in the UI.
- **Avoid Locked-Down Aggregators**: Never scrape LinkedIn/Indeed/Glassdoor/Wellfound directly (anti-bot walls + IP bans); pull directly from company ATS APIs, open RSS/JSON feeds, YC OSS, and HN Who is Hiring.
- **Secrets**: `INGEST_SECRET`, `GITHUB_DISPATCH_TOKEN`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `AUTH_SECRET` live in Wrangler secrets (`wrangler secret put`) and `web/.dev.vars` locally—never in git or `wrangler.jsonc`.
- **Auth & Profile**: Google OAuth 2.0 + PKCE (`S256`) at `/auth/google` + `/auth/google/callback` with D1 `sessions` (`jobot_session` HttpOnly cookie, SHA-256 `token_hash`), account sync (`/api/account/sync`), and `/profile` (saved jobs, editable `user_interests`, interest-scored recommendations, and MCP API keys / OAuth connections).
- **MCP & OAuth 2.1**: Remote Streamable HTTP + legacy SSE MCP server (`protocolVersion: 2025-03-26`) at `/mcp`, `/mcp/sse`, `/mcp/message` handled in `web/workers/app.ts` (`handleMcpOrOAuthRequest`), with RFC 9728/8414/7591 discovery & OAuth 2.1 PKCE (`/oauth/register`, `/oauth/authorize`, `/oauth/deny`, `/oauth/token` with 60s refresh rotation grace), `/connect` consent UI, long-lived `jobot_live_*` API keys (`/api/mcp-keys`), shared tool engine (`web/app/lib/mcp/tools.ts` + `/api/v1/tools`), and `@jobot/mcp-server` stdio bridge (`mcp-server/`).
