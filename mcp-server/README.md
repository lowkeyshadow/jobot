# @jobot/mcp-server

Local stdio-to-remote bridge for the Jobot MCP server. It wraps `mcp-remote` and forwards your Jobot API key as a Bearer token.

## Setup

### ChatGPT (Remote OAuth)

Add a remote MCP connector pointing at:

```
https://jobot.dev/mcp
```

ChatGPT handles OAuth automatically through the Jobot consent flow. No local install needed.

### Claude Desktop / Cursor / Windsurf (local stdio)

Get an API key at `https://jobot.dev/profile` (prefix `jobot_live_`), then configure your client to run:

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

- `search_jobs` — search active jobs
- `get_job_details` — inspect a job posting
- `get_my_interests` / `update_my_interests` — manage interests
- `get_personalized_jobs` — personalized job feed
- `list_my_radars` / `save_radar` / `run_radar` / `get_radar_stats` — manage job radars
- `list_saved_jobs` / `set_job_state` / `review_saved_jobs` — manage saved jobs
- `find_jobs` — structured search by query, mode, and region
