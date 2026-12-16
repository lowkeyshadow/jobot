import { index, route, type RouteConfig } from "@react-router/dev/routes";

export default [
  index("routes/home.tsx"),
  route("profile", "routes/profile.tsx"),
  route("api/health", "routes/api.health.ts"),
  route("api/ingest/state", "routes/api.ingest.state.ts"),
  route("api/ingest", "routes/api.ingest.ts"),
  route("api/jobs", "routes/api.jobs.ts"),
  route("api/account/sync", "routes/api.account.sync.ts"),
  route("auth/google", "routes/auth.google.ts"),
  route("auth/google/callback", "routes/auth.google.callback.ts"),
  route("auth/logout", "routes/auth.logout.ts"),
] satisfies RouteConfig;
