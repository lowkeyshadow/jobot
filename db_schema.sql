-- Canonical Cloudflare D1 (SQLite + FTS5) Schema Reference for Jobot
-- Keep in lockstep with web/migrations/NNNN_*.sql

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,                              -- sha256(source + ':' + canonical_url)[:24]
  content_hash TEXT NOT NULL,                       -- sha256 of mutable fields for delta ingest
  source TEXT NOT NULL,                             -- greenhouse | lever | ashby | smartrecruiters | workable | rippling | recruitee | arbeitnow | jobicy | remoteok | wwr | remotive | himalayas | workingnomads | cryptocurrencyjobs | cryptojobslist | japandev | web3career | simplify_newgrad | simplify_internships | speedyapply | vanshb | yc | hn
  external_id TEXT NOT NULL DEFAULT '',
  company TEXT NOT NULL,
  company_slug TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  location TEXT NOT NULL DEFAULT 'Remote',
  work_mode TEXT NOT NULL DEFAULT 'unknown',        -- remote | hybrid | onsite | unknown
  region TEXT NOT NULL DEFAULT 'global',            -- global | us | eu | india | apac | latam | other
  role_category TEXT NOT NULL DEFAULT 'other',      -- backend | frontend | fullstack | swe | mobile | devops | ai_ml | security | data | product | uncertain | other
  tags_json TEXT NOT NULL DEFAULT '[]',             -- JSON array of normalized lowercase tech tags
  tags_text TEXT NOT NULL DEFAULT '',               -- Space-separated tags for FTS5 indexing
  salary_min INTEGER,
  salary_max INTEGER,
  salary_currency TEXT,
  apply_url TEXT NOT NULL,
  source_url TEXT NOT NULL DEFAULT '',              -- Attribution URL (required by RemoteOK/WWR)
  description_snippet TEXT NOT NULL DEFAULT '',     -- Clean plain-text excerpt (<= 360 chars)
  description_html TEXT NOT NULL DEFAULT '',        -- Sanitized HTML/text for Inspector drawer (inline fallback)
  posted_at TEXT NOT NULL,                          -- ISO-8601 UTC timestamp
  first_seen_at TEXT NOT NULL,                      -- ISO-8601 UTC timestamp
  last_seen_at TEXT NOT NULL,                       -- ISO-8601 UTC timestamp
  is_active INTEGER NOT NULL DEFAULT 1,             -- 1 = active, 0 = expired (>14d unseen)
  experience_level TEXT NOT NULL DEFAULT 'unspecified', -- internship | fresher | entry | junior_mid | mid | senior | unspecified
  description_key TEXT NOT NULL DEFAULT '',         -- Optional R2 object key (e.g. jobs/<content_hash>.html)
  canonical_key TEXT NOT NULL DEFAULT '',           -- Cross-source deduplication fingerprint
  years_min INTEGER,                                -- Extracted minimum years of experience
  years_max INTEGER,                                -- Extracted maximum years of experience
  quality_score INTEGER NOT NULL DEFAULT 70,        -- 0..100 listing quality & reliability score
  intelligence_json TEXT NOT NULL DEFAULT '{}',     -- Required/optional skills, education, salary status, flags, functionalArea, geoScope, confidence
  geo_scope TEXT NOT NULL DEFAULT '',               -- Extracted geo scope for indexed filtering
  salary_usd_max INTEGER                            -- Normalized USD max salary for indexed sorting
);

CREATE INDEX IF NOT EXISTS idx_jobs_active_posted ON jobs (is_active, posted_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_active_mode_posted ON jobs (is_active, work_mode, posted_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_active_role_posted ON jobs (is_active, role_category, posted_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_active_region_posted ON jobs (is_active, region, posted_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_active_exp_posted ON jobs (is_active, experience_level, posted_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_source_active ON jobs (source, is_active);
CREATE INDEX IF NOT EXISTS idx_jobs_active_source ON jobs (is_active, source);
CREATE INDEX IF NOT EXISTS idx_jobs_last_seen ON jobs (is_active, last_seen_at);
CREATE INDEX IF NOT EXISTS idx_jobs_active_first_seen ON jobs (is_active, first_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_active_remote_first ON jobs (
  is_active,
  (CASE work_mode WHEN 'remote' THEN 0 WHEN 'hybrid' THEN 1 WHEN 'unknown' THEN 2 ELSE 3 END),
  posted_at DESC,
  id DESC
);
CREATE INDEX IF NOT EXISTS idx_jobs_company_lower_first_seen ON jobs (lower(company), first_seen_at);
CREATE INDEX IF NOT EXISTS idx_jobs_active_company_slug_lower ON jobs (is_active, lower(company_slug));
CREATE INDEX IF NOT EXISTS idx_jobs_active_canonical ON jobs (is_active, canonical_key);
CREATE INDEX IF NOT EXISTS idx_jobs_active_quality_posted ON jobs (is_active, quality_score DESC, posted_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_active_geo_posted ON jobs (is_active, geo_scope, posted_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_active_salary_usd ON jobs (is_active, salary_usd_max DESC, posted_at DESC);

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
CREATE TRIGGER jobs_au AFTER UPDATE OF title, company, tags_text, location, description_snippet ON jobs BEGIN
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

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  email_verified INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL DEFAULT '',
  avatar_url TEXT NOT NULL DEFAULT '',
  theme TEXT NOT NULL DEFAULT 'dark',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_login_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  provider_account_id TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (provider, provider_account_id)
);

CREATE INDEX IF NOT EXISTS idx_oauth_accounts_user ON oauth_accounts (user_id);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  user_agent TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions (expires_at);

CREATE TABLE IF NOT EXISTS user_radars (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  filters_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_user_radars_user ON user_radars (user_id, created_at);

CREATE TABLE IF NOT EXISTS user_job_states (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  job_id TEXT NOT NULL,
  state TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, job_id)
);

CREATE INDEX IF NOT EXISTS idx_user_job_states_user_state ON user_job_states (user_id, state);

CREATE TABLE IF NOT EXISTS user_interests (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  roles_json TEXT NOT NULL DEFAULT '[]',
  work_modes_json TEXT NOT NULL DEFAULT '[]',
  regions_json TEXT NOT NULL DEFAULT '[]',
  experience_levels_json TEXT NOT NULL DEFAULT '[]',
  skills_json TEXT NOT NULL DEFAULT '[]',
  companies_json TEXT NOT NULL DEFAULT '[]',
  salary_only INTEGER NOT NULL DEFAULT 0,
  last_checked_at TEXT,
  updated_at TEXT NOT NULL,
  excluded_skills_json TEXT NOT NULL DEFAULT '[]',
  learning_skills_json TEXT NOT NULL DEFAULT '[]',
  skill_proficiencies_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS user_api_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  last_used_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_user_api_keys_user ON user_api_keys (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id TEXT PRIMARY KEY,
  client_name TEXT NOT NULL,
  redirect_uris_json TEXT NOT NULL,
  grant_types_json TEXT NOT NULL,
  response_types_json TEXT NOT NULL,
  token_endpoint_auth_method TEXT NOT NULL DEFAULT 'none',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_pending_requests (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT '',
  code_challenge TEXT NOT NULL,
  code_challenge_method TEXT NOT NULL DEFAULT 'S256',
  scope TEXT NOT NULL,
  resource TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_oauth_pending_expires ON oauth_pending_requests (expires_at);

CREATE TABLE IF NOT EXISTS oauth_authorization_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  scope TEXT NOT NULL,
  resource TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_oauth_codes_expires ON oauth_authorization_codes (expires_at);

CREATE TABLE IF NOT EXISTS oauth_access_tokens (
  id TEXT PRIMARY KEY,
  access_token_hash TEXT NOT NULL UNIQUE,
  refresh_token_hash TEXT UNIQUE,
  previous_refresh_token_hash TEXT,
  rotated_at TEXT,
  client_id TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope TEXT NOT NULL,
  resource TEXT NOT NULL,
  access_expires_at TEXT NOT NULL,
  refresh_expires_at TEXT NOT NULL,
  revoked_at TEXT,
  last_used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_oauth_tokens_user ON oauth_access_tokens (user_id, revoked_at);
CREATE INDEX IF NOT EXISTS idx_oauth_tokens_prev_refresh ON oauth_access_tokens (previous_refresh_token_hash);

CREATE TABLE IF NOT EXISTS candidate_profiles (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0,
  target_titles_json TEXT NOT NULL DEFAULT '[]',
  roles_json TEXT NOT NULL DEFAULT '[]',
  work_modes_json TEXT NOT NULL DEFAULT '[]',
  regions_json TEXT NOT NULL DEFAULT '[]',
  preferred_locations_json TEXT NOT NULL DEFAULT '[]',
  experience_levels_json TEXT NOT NULL DEFAULT '[]',
  years_experience REAL NOT NULL DEFAULT 0,
  education_level TEXT NOT NULL DEFAULT 'bachelors',
  degree TEXT NOT NULL DEFAULT '',
  graduation_year INTEGER,
  skills_json TEXT NOT NULL DEFAULT '[]',
  excluded_skills_json TEXT NOT NULL DEFAULT '[]',
  projects_json TEXT NOT NULL DEFAULT '[]',
  experience_json TEXT NOT NULL DEFAULT '[]',
  links_json TEXT NOT NULL DEFAULT '{}',
  resume_text TEXT NOT NULL DEFAULT '',
  salary_min INTEGER,
  salary_currency TEXT NOT NULL DEFAULT 'USD',
  salary_only INTEGER NOT NULL DEFAULT 0,
  work_auth_json TEXT NOT NULL DEFAULT '{}',
  companies_json TEXT NOT NULL DEFAULT '[]',
  completeness INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  learning_skills_json TEXT NOT NULL DEFAULT '[]'
);

CREATE INDEX IF NOT EXISTS idx_candidate_profiles_user ON candidate_profiles (user_id, is_default DESC, updated_at DESC);

CREATE TABLE IF NOT EXISTS job_applications (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  job_id TEXT NOT NULL,
  profile_id TEXT,
  stage TEXT NOT NULL DEFAULT 'shortlisted',
  applied_at TEXT,
  follow_up_at TEXT,
  recruiter_name TEXT NOT NULL DEFAULT '',
  recruiter_contact TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  rejection_reason TEXT NOT NULL DEFAULT '',
  job_snapshot_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, job_id)
);

CREATE INDEX IF NOT EXISTS idx_job_applications_user_stage ON job_applications (user_id, stage, updated_at DESC);

CREATE TABLE IF NOT EXISTS job_feedback (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  job_id TEXT NOT NULL,
  signal TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, job_id)
);

CREATE INDEX IF NOT EXISTS idx_job_feedback_user ON job_feedback (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS facet_snapshots (
  id INTEGER PRIMARY KEY,
  snapshot_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
