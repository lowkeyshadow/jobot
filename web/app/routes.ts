import { index, route, type RouteConfig } from "@react-router/dev/routes";

export default [
  index("routes/home.tsx"),
  route("api/health", "routes/api.health.ts"),
  route("api/ingest/state", "routes/api.ingest.state.ts"),
  route("api/ingest", "routes/api.ingest.ts"),
  route("api/jobs", "routes/api.jobs.ts"),
] satisfies RouteConfig;
