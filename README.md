# Jobot

A $0/month remote job radar: React Router 7 on Cloudflare Workers + D1 (SQLite FTS5), fed by a Python ATS scraper that runs nightly in GitHub Actions.

- **Live URL**: [https://jobot.touchwood.workers.dev](https://jobot.touchwood.workers.dev)
- **GitHub**: [https://github.com/lowkeyshadow/jobot](https://github.com/lowkeyshadow/jobot)

## Architecture

- **`web/`** — React Router 7 + `@cloudflare/vite-plugin`, deployed as one Worker with static assets (`web/wrangler.jsonc`).
- **D1** — `jobot-db` stores `jobs`, `sources`, `ingest_runs`, and account/sync tables (`users`, `oauth_accounts`, `sessions`, `user_radars`, `user_job_states`, `user_interests`); keyword search goes through the `jobs_fts` FTS5 index. Migrations live in `web/migrations/` and mirror `db_schema.sql`.
- **`scraper/`** — Python 3.12 (`uv`) adapters for Greenhouse, Lever, Ashby, SmartRecruiters, and RSS/JSON feeds. It fetches `/api/ingest/state`, then pushes only new/changed/expired rows to `/api/ingest` with Bearer auth.
- **Automation** — Worker `scheduled()` (`15 20 * * *` UTC) dispatches `.github/workflows/scrape.yml`; a fallback cron (`37 20 * * *`) covers missed dispatches. `.github/workflows/ci.yml` verifies PRs and `.github/workflows/deploy.yml` ships `main`.

## Prerequisites

- Node.js >= 20 and pnpm 10
- Python 3.12 + [uv](https://docs.astral.sh/uv/)
- A Cloudflare account with D1 and Workers enabled

## Local development

```bash
pnpm install

# Apply migrations to the local D1 database
pnpm --filter @jobot/web db:migrate:local

# Start the Worker dev server (http://localhost:8787)
pnpm dev

# Dry-run the scraper (fetches sources, no writes)
pnpm scrape:dry
```

To push scraped jobs to a running local Worker, create `web/.dev.vars`:

```dotenv
INGEST_SECRET=dev-secret
GOOGLE_CLIENT_ID=your-google-client-id.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=your-google-client-secret
AUTH_SECRET=any-long-random-hex-or-base64-secret
```

Then run the scraper with:

```bash
JOBOT_BASE_URL=http://127.0.0.1:8787 INGEST_SECRET=dev-secret \
  uv run --project scraper jobot-scraper
```

## Verification

```bash
pnpm test                  # migrations + web typecheck/lint/vitest + pytest/ruff
pnpm validate:migrations   # D1 migration + schema parity only
pnpm typecheck
pnpm lint
```

`scripts/run-tests.mjs` forces `TZ=UTC` and skips any subproject whose toolchain is not installed, so it can be run piecemeal.

## D1 provisioning

```bash
# Create the database once
pnpm exec wrangler d1 create jobot-db

# Copy the returned database_id into web/wrangler.jsonc
# (d1_databases[0].database_id)

pnpm --filter @jobot/web db:migrate:local    # local
pnpm --filter @jobot/web db:migrate:remote   # production
```

## Secrets

**Cloudflare Worker** (`wrangler secret put <NAME>` from `web/`):

| Name | Purpose |
| :--- | :--- |
| `INGEST_SECRET` | Bearer token shared with the scraper |
| `GITHUB_DISPATCH_TOKEN` | Fine-grained PAT with Actions:write to dispatch `scrape.yml` |
| `GOOGLE_CLIENT_ID` | Google OAuth 2.0 Web Application Client ID |
| `GOOGLE_CLIENT_SECRET` | Google OAuth 2.0 Web Application Client Secret |
| `AUTH_SECRET` | 32+ byte random secret used to HMAC-sign short-lived OAuth PKCE state cookies |
| `APP_URL` | Optional canonical origin override (defaults to request origin) |

`GITHUB_OWNER`, `GITHUB_REPO`, `GITHUB_WORKFLOW`, and `GITHUB_REF` are non-secret vars in `web/wrangler.jsonc`.

**GitHub Actions** (repository secrets or variables):

| Name | Required | Purpose |
| :--- | :--- | :--- |
| `JOBOT_BASE_URL` | yes | Deployed Worker URL (secret or variable) |
| `INGEST_SECRET` | yes | Must match the Worker secret |
| `CLOUDFLARE_API_TOKEN` | deploy | Workers + D1 edit token |
| `CLOUDFLARE_ACCOUNT_ID` | deploy | Cloudflare account ID |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` | optional | Telegram digest |
| `DISCORD_WEBHOOK_URL` | optional | Discord digest |
| `NTFY_TOPIC` / `NTFY_BASE_URL` | optional | ntfy.sh digest |

## Limits

Jobot targets Cloudflare and GitHub free tiers: FTS5 plus composite indexes keep D1 row scans low, ingest is delta-only, and scraping never runs inside a Worker. See `limits_and_units.md`.
