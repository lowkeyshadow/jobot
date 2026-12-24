# @jobot/mcp-server

Local stdio-to-remote bridge for the Jobot MCP server. It wraps `mcp-remote` and forwards your Jobot API key as a Bearer token.

## Setup

### ChatGPT (Remote OAuth)

Add a remote MCP connector pointing at:

```
https://jobot.touchwood.workers.dev/mcp
```

ChatGPT handles OAuth automatically through the Jobot consent flow. No local install needed.

### Claude Desktop / Cursor / Windsurf (local stdio)

Get an API key at `https://jobot.touchwood.workers.dev/profile` (prefix `jobot_live_`), then configure your client to run:

```json
{
  "mcpServers": {
    "jobot": {
      "command": "npx",
      "args": ["-y", "@jobot/mcp-server"],
      "env": {
        "JOBOT_API_KEY": "jobot_live_..."
      }
    }
  }
}
```

Or run directly:

```bash
JOBOT_API_KEY=jobot_live_... npx -y @jobot/mcp-server
```

You can override the endpoint with `JOBOT_MCP_URL` or `--url` (HTTPS required; `http://localhost` and `http://127.0.0.1` must include an explicit port). API key may also be passed via `--api-key` or the `API_KEY` fallback env var.

## Tools

The MCP server currently exposes 18 tools:

- `search_jobs` — Search active jobs using indexed filters and full-text search (`q`, `mode`/`modes`, `role`/`roles`, `region`/`regions`, `exp`/`exps`, `sources`, `tags`/`exclude_tags`/`tag_mode`, `min_salary`, `queries`, `locations`, `days`, `salaryOnly`, `sort`, `page`, `page_size`). Hidden jobs are excluded for the authenticated user. Returned jobs include `canonical_key`, `years_min`, `years_max`, `quality_score`, and parsed intelligence fields (`geo_scope`, `eligible_countries`, `functional_area`, `role_confidence`, `exp_confidence`, `geo_confidence`, `required_skills`, `optional_skills`).
- `get_job_details` — Fetch the full details of a single active job by `job_id`, including the same canonical, experience, quality, and intelligence fields as `search_jobs`.
- `get_my_interests` — Read the authenticated user's saved interest profile (roles, work modes, regions, experience levels, skills, excluded skills, companies, salary preference).
- `update_my_interests` — Replace the authenticated user's interest profile. Non-skill tokens in `skills` (for example `remote`) are migrated into `workModes` or removed from `skills`; the result includes `normalized_changes` and `warnings` describing any such normalization.
- `get_personalized_jobs` — Return jobs scored against the authenticated user's interests and radars, including `score`, `reasons`, and new-discovery flags. When a recommendation carries match details, jobs also include `eligibility_status`, `skills_match`, `experience_match`, `location_match`, and `missing_requirements`. The result includes `profile_warnings` (for example when no technical skills are configured or non-skill tokens were normalized). Hidden jobs are excluded.
- `list_my_radars` — List the built-in starter radars plus the authenticated user's saved custom radars.
- `run_radar` — Run a starter or saved radar by `radar_id` (with optional `page`/`page_size`) and return its matching active jobs. Hidden jobs are excluded.
- `save_radar` — Create or update a custom radar for the authenticated user from `name` and radar `filters` (an optional `radar_id` updates an existing radar).
- `list_saved_jobs` — List jobs the authenticated user has saved, with `saved_at`.
- `set_job_state` — Set a job to `saved` or `hidden` for the authenticated user, or clear the state with `none` (or null).
- `get_radar_stats` — Return ingest/source telemetry plus the authenticated user's saved, hidden, and radar counts. Telemetry includes `healthy_sources`, `failed_sources_count`, `pending_sources_count`, `failed_sources` (up to 50, with key/adapter/label/last error/last run), `last_successful_ingest_at`, and `last_run` (started/finished times, status, fetched/inserted/updated/expired/duplicate counts, duration, and notes).
- `discover_jobs_nl` — Translate a natural-language job request (`q`) into indexed Jobot filters and return matching active jobs with the parsed query. Hidden jobs are excluded.
- `list_candidate_profiles` — List the authenticated user's candidate profiles, including the active default profile.
- `upsert_candidate_profile` — Create or update a candidate profile for the authenticated user (target titles, roles, work modes, regions, locations, experience, skills, links, resume text, salary, work authorization, and companies).
- `analyze_job_match` — Analyze how well a job (`job_id`) matches the authenticated user's candidate profile (optionally a given `profile_id` and/or supplied `resume_text`) and return the match analysis/score.
- `list_pipeline` — List the authenticated user's job application pipeline entries (optionally filtered by `stage`) and per-stage counts.
- `update_pipeline_stage` — Create or update a job application pipeline entry for `job_id` (stage, applied/follow-up dates, recruiter contact, notes, rejection reason), returning the entry and updated counts.
- `submit_job_feedback` — Record relevance feedback (`signal`, optional `metadata`) for a job to personalize future matching, returning the feedback and current adjustments.
