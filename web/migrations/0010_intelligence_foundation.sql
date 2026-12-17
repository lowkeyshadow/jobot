-- Phase 1-4 Intelligence Foundation: Job quality/dedup metadata, multi-profile candidates, ATS pipeline, and feedback loop

ALTER TABLE jobs ADD COLUMN canonical_key TEXT NOT NULL DEFAULT '';
ALTER TABLE jobs ADD COLUMN years_min INTEGER;
ALTER TABLE jobs ADD COLUMN years_max INTEGER;
ALTER TABLE jobs ADD COLUMN quality_score INTEGER NOT NULL DEFAULT 70;
ALTER TABLE jobs ADD COLUMN intelligence_json TEXT NOT NULL DEFAULT '{}';

CREATE INDEX IF NOT EXISTS idx_jobs_active_canonical ON jobs (is_active, canonical_key);
CREATE INDEX IF NOT EXISTS idx_jobs_active_quality_posted ON jobs (is_active, quality_score DESC, posted_at DESC);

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
  updated_at TEXT NOT NULL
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
