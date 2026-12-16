import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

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
    postedAt: text("posted_at").notNull(),
    firstSeenAt: text("first_seen_at").notNull(),
    lastSeenAt: text("last_seen_at").notNull(),
    isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  },
  (table) => [
    index("idx_jobs_active_posted").on(table.isActive, table.postedAt),
    index("idx_jobs_active_mode_posted").on(
      table.isActive,
      table.workMode,
      table.postedAt,
    ),
    index("idx_jobs_active_role_posted").on(
      table.isActive,
      table.roleCategory,
      table.postedAt,
    ),
    index("idx_jobs_active_region_posted").on(
      table.isActive,
      table.region,
      table.postedAt,
    ),
    index("idx_jobs_active_exp_posted").on(
      table.isActive,
      table.experienceLevel,
      table.postedAt,
    ),
    index("idx_jobs_source_active").on(table.source, table.isActive),
    index("idx_jobs_last_seen").on(table.isActive, table.lastSeenAt),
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
  (table) => [index("idx_ingest_runs_started").on(table.startedAt)],
);

export type JobRow = typeof jobs.$inferSelect;
export type NewJobRow = typeof jobs.$inferInsert;
export type SourceRow = typeof sources.$inferSelect;
export type IngestRunRow = typeof ingestRuns.$inferSelect;
