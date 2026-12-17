import { index, route, type RouteConfig } from "@react-router/dev/routes";

export default [
  index("routes/home.tsx"),
  route("connect", "routes/connect.tsx"),
  route("profile", "routes/profile.tsx"),
  route("api/health", "routes/api.health.ts"),
  route("api/ingest/state", "routes/api.ingest.state.ts"),
  route("api/ingest", "routes/api.ingest.ts"),
  route("api/jobs", "routes/api.jobs.ts"),
  route("api/facets", "routes/api.facets.ts"),
  route("api/job-description", "routes/api.job-description.ts"),
  route("api/account/sync", "routes/api.account.sync.ts"),
  route("api/oauth/pending-info", "routes/api.oauth.pending-info.ts"),
  route("api/oauth/approve", "routes/api.oauth.approve.ts"),
  route("api/oauth/connections", "routes/api.oauth.connections.ts"),
  route("api/mcp-keys", "routes/api.mcp-keys.ts"),
  route("api/v1/tools", "routes/api.v1.tools.ts"),
  route("auth/google", "routes/auth.google.ts"),
  route("auth/google/callback", "routes/auth.google.callback.ts"),
  route("auth/logout", "routes/auth.logout.ts"),
] satisfies RouteConfig;
