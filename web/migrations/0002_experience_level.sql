ALTER TABLE jobs ADD COLUMN experience_level TEXT NOT NULL DEFAULT 'unspecified';

CREATE INDEX IF NOT EXISTS idx_jobs_active_exp_posted ON jobs (is_active, experience_level, posted_at DESC);
