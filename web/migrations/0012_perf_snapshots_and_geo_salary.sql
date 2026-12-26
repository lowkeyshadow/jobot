ALTER TABLE jobs ADD COLUMN geo_scope TEXT NOT NULL DEFAULT '';
ALTER TABLE jobs ADD COLUMN salary_usd_max INTEGER;
CREATE INDEX IF NOT EXISTS idx_jobs_active_geo_posted ON jobs (is_active, geo_scope, posted_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_active_salary_usd ON jobs (is_active, salary_usd_max DESC, posted_at DESC);
CREATE TABLE IF NOT EXISTS facet_snapshots (
  id INTEGER PRIMARY KEY,
  snapshot_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
