-- Expression indexes to eliminate full-table scans on remote-first home feed
-- and case-insensitive company interest matching / first-seen lookups.

CREATE INDEX IF NOT EXISTS idx_jobs_active_remote_first ON jobs (
  is_active,
  (CASE work_mode WHEN 'remote' THEN 0 WHEN 'hybrid' THEN 1 WHEN 'unknown' THEN 2 ELSE 3 END),
  posted_at DESC,
  id DESC
);

CREATE INDEX IF NOT EXISTS idx_jobs_company_lower_first_seen ON jobs (
  lower(company),
  first_seen_at
);

CREATE INDEX IF NOT EXISTS idx_jobs_active_company_lower ON jobs (
  is_active,
  lower(company)
);

CREATE INDEX IF NOT EXISTS idx_jobs_active_company_slug_lower ON jobs (
  is_active,
  lower(company_slug)
);
