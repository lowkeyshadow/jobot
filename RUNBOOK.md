# Jobot Production Operations Runbook

## 1. Worker Rollback (`wrangler rollback`)

Jobot runs as a single Cloudflare Worker with Static Assets (`web/wrangler.jsonc`, Worker name `jobot`).

- Inspect live deployment versions dynamically via `npx wrangler versions list` (never rely on hardcoded Version IDs in docs).

```bash
cd web
# Inspect recent deployments before rolling back
npx wrangler versions list

# Roll back immediately to the previous known-good version ID from versions list
npx wrangler rollback <previous-version-id>

# Verify health and MCP/OAuth endpoints after rollback
cd ..
node scripts/verify-production.mjs
```

---

## 2. D1 Backup & Time-Travel Restore

Target database: `jobot-db` (`4924e38d-87ab-4e65-accd-c29ab992330b`, region `APAC`).

### Backup (`wrangler d1 export --table`)
**CRITICAL**: You MUST export base tables explicitly and **exclude the `jobs_fts` virtual table** (and its internal `jobs_fts_*` shadow tables). Exporting `jobs_fts` breaks portable SQL dumps because `jobs_fts` is an external-content FTS5 index (`content='jobs', content_rowid='rowid'`) maintained automatically by the `jobs_ai`, `jobs_ad`, and `jobs_au` triggers.

```bash
BACKUP_DIR="backups/d1-$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$BACKUP_DIR"

TABLES=(
  jobs sources ingest_runs
  users oauth_accounts sessions
  user_radars user_job_states user_interests user_api_keys
  oauth_clients oauth_pending_requests oauth_authorization_codes oauth_access_tokens
  candidate_profiles job_applications job_feedback
)

for tbl in "${TABLES[@]}"; do
  npx wrangler d1 export jobot-db --remote --table "$tbl" --output "$BACKUP_DIR/${tbl}.sql"
done
```

### Restore (`wrangler d1 time-travel restore`)
Inspect available bookmarks or restore directly to the verified baseline bookmark:

```bash
# Optional: inspect current bookmark before restoring
npx wrangler d1 time-travel info jobot-db

# Restore to a verified bookmark from time-travel info
npx wrangler d1 time-travel restore jobot-db \
  --bookmark=<verified-bookmark-id>

# Post-restore sanity checks
npx wrangler d1 execute jobot-db --remote --command \
  "SELECT count(*) AS active_jobs FROM jobs WHERE is_active = 1;"
node scripts/verify-production.mjs
```

If FTS5 ever drifts after a manual restore, rebuild the index without touching `jobs`:
```bash
npx wrangler d1 execute jobot-db --remote --command \
  "INSERT INTO jobs_fts(jobs_fts) VALUES('rebuild');"
```

---

## 3. Failed Ingestion Recovery

Nightly scraping runs via Cloudflare Worker `scheduled()` (`15 20 * * *` UTC) dispatching `.github/workflows/scrape.yml` (with fallback cron `37 20 * * *`), which calls `/api/ingest/state` and `/api/ingest` (`Bearer INGEST_SECRET`, validated via `crypto.subtle.timingSafeEqual`) and purges edge cache (`/`, `/api/jobs`, `/api/facets`, `/api/job-description`).

1. **Diagnose**:
   - Call MCP `get_radar_stats` or query D1 `ingest_runs` & `sources`:
     ```bash
     npx wrangler d1 execute jobot-db --remote --command \
       "SELECT id, started_at, status, fetched_count, inserted_count, updated_count, expired_count, notes FROM ingest_runs ORDER BY id DESC LIMIT 5;"
     ```
   - Check GitHub Actions logs: `gh run list --workflow=scrape.yml --limit 5` and `gh run view <run-id> --log-failed`.
2. **Fix common causes**:
   - `401 unauthorized`: Verify `INGEST_SECRET` matches between Cloudflare (`npx wrangler secret list` in `web/`) and GitHub Actions repository secrets.
   - `422 invalid_payload` / `500`: Run `cd scraper && uv run jobot-scraper --dry-run` locally to inspect malformed source payloads before retrying.
3. **Re-run safely** (only if D1 daily write budget has headroom — see Section 4):
   ```bash
   gh workflow run scrape.yml -f trigger=manual
   ```

---

## 4. Deferred-Job Resume (D1 100k Write Limit)

- **Hard Free-Tier Guardrail**: Cloudflare D1 Free Tier caps writes at **100,000 rows/day** (resets `00:00 UTC`). `.github/workflows/scrape.yml` enforces `--max-rows-written 95000 --max-sync-seconds 900`, and `CONSERVATIVE_ROWS_PER_JOB` budgets ~14 D1 row writes per job (main table + FTS5 + indexes).
- **Rate Cap**: Run **at most 1 full scrape per UTC day**.
- **Delta Priority (`Delta.changed`)**: `scraper/src/jobot_scraper/diff_sync.py` always orders `Delta.changed` as `[*self.updated, *self.new]` so updates to existing active jobs sync **before** new-row inserts (`new` rows are further prioritized by engineering roles, `remote`, `india`/`global`, quality score, and recency).
- **Resuming after `budget_exhausted: true` / `deferred_jobs > 0`**:
  1. **Do not** re-trigger `scrape.yml` during the same UTC day; additional writes risk hitting D1's hard 100k cutoff.
  2. Wait until after **`00:00 UTC`** (either the next `15 20 * * *` UTC cron or a manual `gh workflow run scrape.yml` after `00:00 UTC`).
  3. Because deferred jobs were never written to D1, `/api/ingest/state` omits them and the next delta run automatically inserts the remaining backlog.

---

## 5. Bad Classification Recovery

1. **Measure & Diagnose**:
   - Export sample raw postings and ground-truth labels, then evaluate `jobot_scraper.taxonomy.analyze`:
     ```bash
     python3 scripts/benchmark-classification.py --raw path/to/raw.json --gt path/to/gt.json
     ```
2. **Fix & Verify Locally**:
   - Update rules in `scraper/src/jobot_scraper/taxonomy.py`, add regression cases in `scraper/tests/test_taxonomy.py` / `test_intelligence.py`, and re-run:
     ```bash
     cd scraper && uv run pytest tests/test_taxonomy.py tests/test_intelligence.py
     cd .. && python3 scripts/benchmark-classification.py --raw path/to/raw.json --gt path/to/gt.json
     ```
3. **Propagate to Production**:
   - Because `NormalizedJob.content_hash` (`CONTENT_HASH_FIELDS` in `scraper/src/jobot_scraper/models.py`) includes `role_category`, `experience_level`, `work_mode`, `region`, `tags`, and `intelligence_json`, deployed taxonomy fixes automatically mark affected rows as `Delta.updated` on the next daily scrape (`Delta.changed` syncs updates before new rows).
   - For urgent single-row/category fixes without waiting for the next UTC scrape, run a scoped D1 `UPDATE` (respecting the 100k/day write cap and noting `jobs_au` only fires on `title, company, tags_text, location, description_snippet`).
