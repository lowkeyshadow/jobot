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
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_jobs_active_first_seen ON jobs (is_active, first_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_company_first_seen ON jobs (company, first_seen_at);
