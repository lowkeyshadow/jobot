-- Canonical Cloudflare D1 (SQLite + FTS5) Schema Reference for Jobot
-- Keep in lockstep with web/migrations/NNNN_*.sql

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,                              -- sha256(source + ':' + canonical_url)[:24]
  content_hash TEXT NOT NULL,                       -- sha256 of mutable fields for delta ingest
  source TEXT NOT NULL,                             -- greenhouse | lever | ashby | smartrecruiters | arbeitnow | jobicy | remoteok | wwr | yc | hn
  external_id TEXT NOT NULL DEFAULT '',
  company TEXT NOT NULL,
  company_slug TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  location TEXT NOT NULL DEFAULT 'Remote',
  work_mode TEXT NOT NULL DEFAULT 'unknown',        -- remote | hybrid | onsite | unknown
  region TEXT NOT NULL DEFAULT 'global',            -- global | us | eu | india | apac | latam | other
  role_category TEXT NOT NULL DEFAULT 'other',      -- backend | frontend | fullstack | mobile | devops | ai_ml | security | data | product | other
  tags_json TEXT NOT NULL DEFAULT '[]',             -- JSON array of normalized lowercase tech tags
  tags_text TEXT NOT NULL DEFAULT '',               -- Space-separated tags for FTS5 indexing
  salary_min INTEGER,
  salary_max INTEGER,
  salary_currency TEXT,
  apply_url TEXT NOT NULL,
  source_url TEXT NOT NULL DEFAULT '',              -- Attribution URL (required by RemoteOK/WWR)
  description_snippet TEXT NOT NULL DEFAULT '',     -- Clean plain-text excerpt (<= 360 chars)
  description_html TEXT NOT NULL DEFAULT '',        -- Sanitized HTML/text for Inspector drawer
  posted_at TEXT NOT NULL,                          -- ISO-8601 UTC timestamp
  first_seen_at TEXT NOT NULL,                      -- ISO-8601 UTC timestamp
  last_seen_at TEXT NOT NULL,                       -- ISO-8601 UTC timestamp
  is_active INTEGER NOT NULL DEFAULT 1,             -- 1 = active, 0 = expired (>14d unseen)
  experience_level TEXT NOT NULL DEFAULT 'unspecified' -- internship | entry | junior_mid | mid | senior | unspecified
);

CREATE INDEX IF NOT EXISTS idx_jobs_active_posted ON jobs (is_active, posted_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_active_mode_posted ON jobs (is_active, work_mode, posted_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_active_role_posted ON jobs (is_active, role_category, posted_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_active_region_posted ON jobs (is_active, region, posted_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_active_exp_posted ON jobs (is_active, experience_level, posted_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_source_active ON jobs (source, is_active);
CREATE INDEX IF NOT EXISTS idx_jobs_last_seen ON jobs (is_active, last_seen_at);

-- External-content FTS5 index synced via triggers (avoids full-table LIKE scans)
CREATE VIRTUAL TABLE IF NOT EXISTS jobs_fts USING fts5(
  title,
  company,
  tags_text,
  location,
  description_snippet,
  content='jobs',
  content_rowid='rowid'
);

DROP TRIGGER IF EXISTS jobs_ai;
CREATE TRIGGER jobs_ai AFTER INSERT ON jobs BEGIN
  INSERT INTO jobs_fts(rowid, title, company, tags_text, location, description_snippet)
  VALUES (new.rowid, new.title, new.company, new.tags_text, new.location, new.description_snippet);
END;

DROP TRIGGER IF EXISTS jobs_ad;
CREATE TRIGGER jobs_ad AFTER DELETE ON jobs BEGIN
  INSERT INTO jobs_fts(jobs_fts, rowid, title, company, tags_text, location, description_snippet)
  VALUES ('delete', old.rowid, old.title, old.company, old.tags_text, old.location, old.description_snippet);
END;

DROP TRIGGER IF EXISTS jobs_au;
CREATE TRIGGER jobs_au AFTER UPDATE ON jobs BEGIN
  INSERT INTO jobs_fts(jobs_fts, rowid, title, company, tags_text, location, description_snippet)
  VALUES ('delete', old.rowid, old.title, old.company, old.tags_text, old.location, old.description_snippet);
  INSERT INTO jobs_fts(rowid, title, company, tags_text, location, description_snippet)
  VALUES (new.rowid, new.title, new.company, new.tags_text, new.location, new.description_snippet);
END;

CREATE TABLE IF NOT EXISTS sources (
  key TEXT PRIMARY KEY,                             -- e.g. greenhouse:stripe, feed:remoteok
  adapter TEXT NOT NULL,
  label TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  etag TEXT,
  last_run_at TEXT,
  last_status TEXT NOT NULL DEFAULT 'pending',      -- ok | not_modified | error | pending
  last_error TEXT,
  active_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS ingest_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL DEFAULT 'running',           -- running | ok | partial | error
  fetched_count INTEGER NOT NULL DEFAULT 0,
  inserted_count INTEGER NOT NULL DEFAULT 0,
  updated_count INTEGER NOT NULL DEFAULT 0,
  expired_count INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  notes TEXT
);

CREATE INDEX IF NOT EXISTS idx_ingest_runs_started ON ingest_runs (started_at DESC);
