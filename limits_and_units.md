# Limits & Unit Economics — Jobot ($0/Month Target)

All architectural choices keep operating cost strictly at **$0.00/month** across Cloudflare, GitHub Actions, and job sources.

## 1. Cloudflare Free Tier Quotas
| Resource | Free Allowance | Jobot Budget / Guardrail |
| :--- | :--- | :--- |
| **Workers Requests** | **100,000 / day** (resets 00:00 UTC) | Static assets served directly; SSR + `/api/*` well under 5k/day for personal/community use. |
| **Workers CPU Time** | **10 ms / invocation** | Keep SSR loaders lean; use indexed D1 + FTS5 queries; batch ingest chunks <= 50 rows/statement. |
| **Workers Memory** | **128 MB** | Never load unbounded HTML or full DB dumps into Worker memory; stream or paginate (25–50 rows/page). |
| **Workers Subrequests** | **50 / invocation** | Scraping MUST NOT run in Workers; Worker handles only DB queries & 1 GitHub dispatch call in `scheduled()`. |
| **Workers Cron Triggers** | **5 / account** | Uses **1** Cron Trigger (`15 20 * * *` UTC) to dispatch the nightly GitHub Action. |
| **D1 Storage** | **5 GB account / 500 MB per DB** | ~20,000 active jobs with clean text snippets ≈ 30–60 MB (<15% of 1 DB). Prune expired jobs >30d (`prune_before`, max 50/batch); optional R2 HTML offload (`description_key`). |
| **D1 Row Reads** | **5,000,000 / day** (counts rows *scanned*) | Hard cutoff (`D1_ERROR`). Mandatory FTS5 + composite indexes + `caches.default` Edge Cache (`s-maxage=600`) for anonymous `/` & `/api/jobs` + `SUM(sources.active_count)` for unfiltered counts. |
| **D1 Row Writes** | **100,000 / day** | Delta-only ingest (`content_hash`), scoped `jobs_au` trigger (`0006`), no-op `sources` guard, and `--max-rows-written 95000` budget cutoff in `diff_sync.py`. |
| **D1 Databases** | **10 / account** | Uses 1 DB (`jobot-db`). |

## 2. GitHub Actions Quotas
| Repo Visibility | Standard Linux Runner Minutes | Max Job Duration | Inactivity Rule |
| :--- | :--- | :--- | :--- |
| **Public Repo (Recommended)** | **Unlimited ($0)** | 6 hours | `on: schedule` auto-disables after **60 days** without commits (mitigated by Worker Cron `workflow_dispatch`). |
| **Private Repo** | **2,000 mins / month** | 6 hours | ~2 min/night × 30 = **60 mins/month** (3% of quota). |

## 3. Source Rate-Limiting & Etiquette
- **Primary Sources (Public ATS JSON)**: Greenhouse, Lever, Ashby, SmartRecruiters — zero API keys, structured JSON.
- **Open Feeds**: Arbeitnow, Jobicy, Remote OK (requires attribution), We Work Remotely RSS (requires attribution).
- **Politeness Caps**: Up to `24` concurrent HTTP requests (per-host polite pacing in `.github/workflows/scrape.yml`), explicit `User-Agent: JobotRadar/1.0`, `ETag`/`If-Modified-Since` caching where supported, `Retry-After` backoff, and optional sharding (`--shard i/N`) for huge company lists.
