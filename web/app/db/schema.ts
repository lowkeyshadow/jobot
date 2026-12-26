import { desc, sql } from "drizzle-orm";
import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const jobs = sqliteTable(
  "jobs",
  {
    id: text("id").primaryKey(),
    contentHash: text("content_hash").notNull(),
    source: text("source").notNull(),
    externalId: text("external_id").notNull().default(""),
    company: text("company").notNull(),
    companySlug: text("company_slug").notNull().default(""),
    title: text("title").notNull(),
    location: text("location").notNull().default("Remote"),
    workMode: text("work_mode").notNull().default("unknown"),
    region: text("region").notNull().default("global"),
    roleCategory: text("role_category").notNull().default("other"),
    experienceLevel: text("experience_level").notNull().default("unspecified"),
    tagsJson: text("tags_json").notNull().default("[]"),
    tagsText: text("tags_text").notNull().default(""),
    salaryMin: integer("salary_min"),
    salaryMax: integer("salary_max"),
    salaryCurrency: text("salary_currency"),
    applyUrl: text("apply_url").notNull(),
    sourceUrl: text("source_url").notNull().default(""),
    descriptionSnippet: text("description_snippet").notNull().default(""),
    descriptionHtml: text("description_html").notNull().default(""),
    descriptionKey: text("description_key").notNull().default(""),
    postedAt: text("posted_at").notNull(),
    firstSeenAt: text("first_seen_at").notNull(),
    lastSeenAt: text("last_seen_at").notNull(),
    isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
    canonicalKey: text("canonical_key").notNull().default(""),
    yearsMin: integer("years_min"),
    yearsMax: integer("years_max"),
    qualityScore: integer("quality_score").notNull().default(70),
    intelligenceJson: text("intelligence_json").notNull().default("{}"),
    geoScope: text("geo_scope").notNull().default(""),
    salaryUsdMax: integer("salary_usd_max"),
  },
  (table) => [
    index("idx_jobs_active_posted").on(table.isActive, desc(table.postedAt)),
    index("idx_jobs_active_mode_posted").on(
      table.isActive,
      table.workMode,
      desc(table.postedAt),
    ),
    index("idx_jobs_active_role_posted").on(
      table.isActive,
      table.roleCategory,
      desc(table.postedAt),
    ),
    index("idx_jobs_active_region_posted").on(
      table.isActive,
      table.region,
      desc(table.postedAt),
    ),
    index("idx_jobs_active_exp_posted").on(
      table.isActive,
      table.experienceLevel,
      desc(table.postedAt),
    ),
    index("idx_jobs_source_active").on(table.source, table.isActive),
    index("idx_jobs_last_seen").on(table.isActive, table.lastSeenAt),
    index("idx_jobs_active_first_seen").on(
      table.isActive,
      desc(table.firstSeenAt),
    ),
    index("idx_jobs_active_remote_first").on(
      table.isActive,
      sql`(CASE ${table.workMode} WHEN 'remote' THEN 0 WHEN 'hybrid' THEN 1 WHEN 'unknown' THEN 2 ELSE 3 END)`,
      desc(table.postedAt),
      desc(table.id),
    ),
    index("idx_jobs_company_lower_first_seen").on(
      sql`lower(${table.company})`,
      table.firstSeenAt,
    ),
    index("idx_jobs_active_company_slug_lower").on(
      table.isActive,
      sql`lower(${table.companySlug})`,
    ),
    index("idx_jobs_active_canonical").on(
      table.isActive,
      table.canonicalKey,
    ),
    index("idx_jobs_active_quality_posted").on(
      table.isActive,
      desc(table.qualityScore),
      desc(table.postedAt),
    ),
    index("idx_jobs_active_geo_posted").on(
      table.isActive,
      table.geoScope,
      desc(table.postedAt),
    ),
    index("idx_jobs_active_salary_usd").on(
      table.isActive,
      desc(table.salaryUsdMax),
      desc(table.postedAt),
    ),
  ],
);

export const sources = sqliteTable("sources", {
  key: text("key").primaryKey(),
  adapter: text("adapter").notNull(),
  label: text("label").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  etag: text("etag"),
  lastRunAt: text("last_run_at"),
  lastStatus: text("last_status").notNull().default("pending"),
  lastError: text("last_error"),
  activeCount: integer("active_count").notNull().default(0),
});

export const ingestRuns = sqliteTable(
  "ingest_runs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    startedAt: text("started_at").notNull(),
    finishedAt: text("finished_at"),
    status: text("status").notNull().default("running"),
    fetchedCount: integer("fetched_count").notNull().default(0),
    insertedCount: integer("inserted_count").notNull().default(0),
    updatedCount: integer("updated_count").notNull().default(0),
    expiredCount: integer("expired_count").notNull().default(0),
    durationMs: integer("duration_ms").notNull().default(0),
    notes: text("notes"),
  },
  (table) => [index("idx_ingest_runs_started").on(desc(table.startedAt))],
);

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  emailVerified: integer("email_verified", { mode: "boolean" })
    .notNull()
    .default(false),
  name: text("name").notNull().default(""),
  avatarUrl: text("avatar_url").notNull().default(""),
  theme: text("theme").notNull().default("dark"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  lastLoginAt: text("last_login_at").notNull(),
});

export const oauthAccounts = sqliteTable(
  "oauth_accounts",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    providerAccountId: text("provider_account_id").notNull(),
    email: text("email").notNull().default(""),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("idx_oauth_accounts_provider_account").on(
      table.provider,
      table.providerAccountId,
    ),
    index("idx_oauth_accounts_user").on(table.userId),
  ],
);

export const sessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: text("expires_at").notNull(),
    createdAt: text("created_at").notNull(),
    lastSeenAt: text("last_seen_at").notNull(),
    userAgent: text("user_agent").notNull().default(""),
  },
  (table) => [
    index("idx_sessions_user").on(table.userId),
    index("idx_sessions_expires").on(table.expiresAt),
  ],
);

export const userRadars = sqliteTable(
  "user_radars",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    filtersJson: text("filters_json").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_user_radars_user").on(table.userId, table.createdAt),
  ],
);

export const userJobStates = sqliteTable(
  "user_job_states",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    jobId: text("job_id").notNull(),
    state: text("state").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.jobId] }),
    index("idx_user_job_states_user_state").on(table.userId, table.state),
  ],
);

export const userInterests = sqliteTable("user_interests", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  rolesJson: text("roles_json").notNull().default("[]"),
  workModesJson: text("work_modes_json").notNull().default("[]"),
  regionsJson: text("regions_json").notNull().default("[]"),
  experienceLevelsJson: text("experience_levels_json")
    .notNull()
    .default("[]"),
  skillsJson: text("skills_json").notNull().default("[]"),
  companiesJson: text("companies_json").notNull().default("[]"),
  salaryOnly: integer("salary_only", { mode: "boolean" })
    .notNull()
    .default(false),
  lastCheckedAt: text("last_checked_at"),
  updatedAt: text("updated_at").notNull(),
  excludedSkillsJson: text("excluded_skills_json").notNull().default("[]"),
  learningSkillsJson: text("learning_skills_json").notNull().default("[]"),
  skillProficienciesJson: text("skill_proficiencies_json")
    .notNull()
    .default("{}"),
});

export const userApiKeys = sqliteTable(
  "user_api_keys",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    keyPrefix: text("key_prefix").notNull(),
    keyHash: text("key_hash").notNull().unique(),
    lastUsedAt: text("last_used_at"),
    revokedAt: text("revoked_at"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_user_api_keys_user").on(table.userId, desc(table.createdAt)),
  ],
);

export const oauthClients = sqliteTable("oauth_clients", {
  clientId: text("client_id").primaryKey(),
  clientName: text("client_name").notNull(),
  redirectUrisJson: text("redirect_uris_json").notNull(),
  grantTypesJson: text("grant_types_json").notNull(),
  responseTypesJson: text("response_types_json").notNull(),
  tokenEndpointAuthMethod: text("token_endpoint_auth_method")
    .notNull()
    .default("none"),
  createdAt: text("created_at").notNull(),
});

export const oauthPendingRequests = sqliteTable(
  "oauth_pending_requests",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClients.clientId, { onDelete: "cascade" }),
    redirectUri: text("redirect_uri").notNull(),
    state: text("state").notNull().default(""),
    codeChallenge: text("code_challenge").notNull(),
    codeChallengeMethod: text("code_challenge_method").notNull().default("S256"),
    scope: text("scope").notNull(),
    resource: text("resource").notNull(),
    expiresAt: text("expires_at").notNull(),
    consumedAt: text("consumed_at"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [index("idx_oauth_pending_expires").on(table.expiresAt)],
);

export const oauthAuthorizationCodes = sqliteTable(
  "oauth_authorization_codes",
  {
    codeHash: text("code_hash").primaryKey(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClients.clientId, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    redirectUri: text("redirect_uri").notNull(),
    codeChallenge: text("code_challenge").notNull(),
    scope: text("scope").notNull(),
    resource: text("resource").notNull(),
    expiresAt: text("expires_at").notNull(),
    consumedAt: text("consumed_at"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [index("idx_oauth_codes_expires").on(table.expiresAt)],
);

export const oauthAccessTokens = sqliteTable(
  "oauth_access_tokens",
  {
    id: text("id").primaryKey(),
    accessTokenHash: text("access_token_hash").notNull().unique(),
    refreshTokenHash: text("refresh_token_hash").unique(),
    previousRefreshTokenHash: text("previous_refresh_token_hash"),
    rotatedAt: text("rotated_at"),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClients.clientId, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    scope: text("scope").notNull(),
    resource: text("resource").notNull(),
    accessExpiresAt: text("access_expires_at").notNull(),
    refreshExpiresAt: text("refresh_expires_at").notNull(),
    revokedAt: text("revoked_at"),
    lastUsedAt: text("last_used_at"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_oauth_tokens_user").on(table.userId, table.revokedAt),
    index("idx_oauth_tokens_prev_refresh").on(table.previousRefreshTokenHash),
  ],
);

export const candidateProfiles = sqliteTable(
  "candidate_profiles",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    isDefault: integer("is_default", { mode: "boolean" })
      .notNull()
      .default(false),
    targetTitlesJson: text("target_titles_json").notNull().default("[]"),
    rolesJson: text("roles_json").notNull().default("[]"),
    workModesJson: text("work_modes_json").notNull().default("[]"),
    regionsJson: text("regions_json").notNull().default("[]"),
    preferredLocationsJson: text("preferred_locations_json")
      .notNull()
      .default("[]"),
    experienceLevelsJson: text("experience_levels_json")
      .notNull()
      .default("[]"),
    yearsExperience: real("years_experience").notNull().default(0),
    educationLevel: text("education_level").notNull().default("bachelors"),
    degree: text("degree").notNull().default(""),
    graduationYear: integer("graduation_year"),
    skillsJson: text("skills_json").notNull().default("[]"),
    excludedSkillsJson: text("excluded_skills_json").notNull().default("[]"),
    learningSkillsJson: text("learning_skills_json").notNull().default("[]"),
    projectsJson: text("projects_json").notNull().default("[]"),
    experienceJson: text("experience_json").notNull().default("[]"),
    linksJson: text("links_json").notNull().default("{}"),
    resumeText: text("resume_text").notNull().default(""),
    salaryMin: integer("salary_min"),
    salaryCurrency: text("salary_currency").notNull().default("USD"),
    salaryOnly: integer("salary_only", { mode: "boolean" })
      .notNull()
      .default(false),
    workAuthJson: text("work_auth_json").notNull().default("{}"),
    companiesJson: text("companies_json").notNull().default("[]"),
    completeness: integer("completeness").notNull().default(0),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_candidate_profiles_user").on(
      table.userId,
      desc(table.isDefault),
      desc(table.updatedAt),
    ),
  ],
);

export const jobApplications = sqliteTable(
  "job_applications",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    jobId: text("job_id").notNull(),
    profileId: text("profile_id"),
    stage: text("stage").notNull().default("shortlisted"),
    appliedAt: text("applied_at"),
    followUpAt: text("follow_up_at"),
    recruiterName: text("recruiter_name").notNull().default(""),
    recruiterContact: text("recruiter_contact").notNull().default(""),
    notes: text("notes").notNull().default(""),
    rejectionReason: text("rejection_reason").notNull().default(""),
    jobSnapshotJson: text("job_snapshot_json").notNull().default("{}"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.jobId] }),
    index("idx_job_applications_user_stage").on(
      table.userId,
      table.stage,
      desc(table.updatedAt),
    ),
  ],
);

export const jobFeedback = sqliteTable(
  "job_feedback",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    jobId: text("job_id").notNull(),
    signal: text("signal").notNull(),
    metadataJson: text("metadata_json").notNull().default("{}"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.jobId] }),
    index("idx_job_feedback_user").on(table.userId, desc(table.updatedAt)),
  ],
);

export const facetSnapshots = sqliteTable("facet_snapshots", {
  id: integer("id").primaryKey(),
  snapshotJson: text("snapshot_json").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export type JobRow = typeof jobs.$inferSelect;
export type NewJobRow = typeof jobs.$inferInsert;
export type SourceRow = typeof sources.$inferSelect;
export type IngestRunRow = typeof ingestRuns.$inferSelect;
export type UserRow = typeof users.$inferSelect;
export type NewUserRow = typeof users.$inferInsert;
export type OAuthAccountRow = typeof oauthAccounts.$inferSelect;
export type NewOAuthAccountRow = typeof oauthAccounts.$inferInsert;
export type SessionRow = typeof sessions.$inferSelect;
export type NewSessionRow = typeof sessions.$inferInsert;
export type UserRadarRow = typeof userRadars.$inferSelect;
export type NewUserRadarRow = typeof userRadars.$inferInsert;
export type UserJobStateRow = typeof userJobStates.$inferSelect;
export type NewUserJobStateRow = typeof userJobStates.$inferInsert;
export type UserInterestRow = typeof userInterests.$inferSelect;
export type NewUserInterestRow = typeof userInterests.$inferInsert;
export type UserApiKeyRow = typeof userApiKeys.$inferSelect;
export type OAuthClientRow = typeof oauthClients.$inferSelect;
export type OAuthPendingRequestRow = typeof oauthPendingRequests.$inferSelect;
export type OAuthAuthorizationCodeRow = typeof oauthAuthorizationCodes.$inferSelect;
export type OAuthAccessTokenRow = typeof oauthAccessTokens.$inferSelect;
export type CandidateProfileRow = typeof candidateProfiles.$inferSelect;
export type NewCandidateProfileRow = typeof candidateProfiles.$inferInsert;
export type JobApplicationRow = typeof jobApplications.$inferSelect;
export type NewJobApplicationRow = typeof jobApplications.$inferInsert;
export type JobFeedbackRow = typeof jobFeedback.$inferSelect;
export type NewJobFeedbackRow = typeof jobFeedback.$inferInsert;
export type FacetSnapshotRow = typeof facetSnapshots.$inferSelect;
export type NewFacetSnapshotRow = typeof facetSnapshots.$inferInsert;
