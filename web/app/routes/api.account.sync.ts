import { z } from "zod";
import { readBoundedJsonBody } from "../lib/apiHelpers";
import { verifySameOrigin } from "../lib/google-oauth";
import { saveUserInterests } from "../lib/interests";
import {
  clearUserHiddenJobs,
  deleteUserRadar,
  getSessionFromRequest,
  loadUserSyncState,
  mergeLocalStateIntoUser,
  setUserJobState,
  updateUserProfile,
  upsertUserRadar,
} from "../lib/session";
import {
  EXP_FILTERS,
  EXPERIENCE_LEVELS,
  REGIONS,
  ROLE_CATEGORIES,
  SOURCES,
  WORK_MODES,
} from "../lib/validation";
import type { Route } from "./+types/api.account.sync";

const NO_STORE = { "cache-control": "no-store" } as const;

const radarIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9:._-]+$/);

const jobIdSchema = z.string().min(1).max(128);

const optionalEnum = <T extends readonly [string, ...string[]]>(values: T) =>
  z.union([z.enum(values), z.literal("")]).optional();

const radarFiltersSchema = z.object({
  q: z.string().max(200).optional(),
  mode: optionalEnum(WORK_MODES),
  modes: z.array(z.enum(WORK_MODES)).max(20).optional(),
  role: optionalEnum(ROLE_CATEGORIES),
  roles: z.array(z.enum(ROLE_CATEGORIES)).max(20).optional(),
  region: optionalEnum(REGIONS),
  regions: z.array(z.enum(REGIONS)).max(20).optional(),
  exp: optionalEnum(EXP_FILTERS),
  exps: z.array(z.enum(EXP_FILTERS)).max(20).optional(),
  sources: z.array(z.enum(SOURCES)).max(30).optional(),
  tags: z.array(z.string().max(64)).max(20).optional(),
  excludeTags: z.array(z.string().max(64)).max(20).optional(),
  tagMode: z.enum(["all", "any"]).optional(),
  minSalary: z.number().int().min(0).optional(),
  days: z.number().int().nullable().optional(),
  salaryOnly: z.boolean().optional(),
  queries: z.array(z.string().max(120)).max(10).optional(),
  locations: z.array(z.string().max(120)).max(10).optional(),
  minMatchScore: z.number().int().min(0).max(100).optional(),
  notifyNewMatches: z.boolean().optional(),
  lastScannedAt: z.string().max(64).optional(),
});

const radarSchema = z.object({
  id: radarIdSchema,
  name: z.string().min(1).max(80),
  filters: radarFiltersSchema,
  createdAt: z.string().max(64).optional(),
  notifyNewMatches: z.boolean().optional(),
  lastScannedAt: z.string().max(64).optional(),
});

const themeSchema = z.enum(["dark", "light"]);

const interestsSchema = z.object({
  roles: z.array(z.enum(ROLE_CATEGORIES)).max(20).optional(),
  workModes: z.array(z.enum(WORK_MODES)).max(20).optional(),
  regions: z.array(z.enum(REGIONS)).max(20).optional(),
  experienceLevels: z.array(z.enum(EXPERIENCE_LEVELS)).max(20).optional(),
  skills: z.array(z.string().max(64)).max(50).optional(),
  excludedSkills: z.array(z.string().max(64)).max(50).optional(),
  companies: z.array(z.string().max(256)).max(50).optional(),
  salaryOnly: z.boolean().optional(),
});

const syncPayloadSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("bootstrap"),
    radars: z.array(radarSchema).max(50).optional(),
    savedIds: z.array(jobIdSchema).max(2_000).optional(),
    hiddenIds: z.array(jobIdSchema).max(2_000).optional(),
    theme: themeSchema.optional(),
  }),
  z.object({
    action: z.literal("toggle_job"),
    jobId: jobIdSchema,
    state: z.enum(["saved", "hidden"]).nullable(),
  }),
  z.object({ action: z.literal("clear_hidden") }),
  z.object({ action: z.literal("add_radar"), radar: radarSchema }),
  z.object({ action: z.literal("delete_radar"), radarId: radarIdSchema }),
  z.object({ action: z.literal("set_theme"), theme: themeSchema }),
  z.object({
    action: z.literal("update_interests"),
    interests: interestsSchema,
  }),
]);

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = context.cloudflare.env;
  const session = await getSessionFromRequest(
    request,
    env,
    context.cloudflare.ctx,
  );
  if (!session) {
    return Response.json(
      { error: "unauthorized" },
      { status: 401, headers: NO_STORE },
    );
  }

  const state = await loadUserSyncState(env, session.user.id);
  return Response.json({ ok: true, ...state }, { headers: NO_STORE });
}

export async function action({ request, context }: Route.ActionArgs) {
  const env = context.cloudflare.env;

  if (!verifySameOrigin(request)) {
    return Response.json(
      { error: "invalid_origin" },
      { status: 403, headers: NO_STORE },
    );
  }

  const session = await getSessionFromRequest(
    request,
    env,
    context.cloudflare.ctx,
  );
  if (!session) {
    return Response.json(
      { error: "unauthorized" },
      { status: 401, headers: NO_STORE },
    );
  }

  const parsedBody = await readBoundedJsonBody(request);
  if (!parsedBody.ok) {
    return Response.json(
      { error: parsedBody.error },
      { status: parsedBody.status, headers: NO_STORE },
    );
  }
  const body = parsedBody.data;

  const parsed = syncPayloadSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      {
        error: "invalid_payload",
        issues: parsed.error.issues.slice(0, 10).map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      },
      { status: 422, headers: NO_STORE },
    );
  }

  const userId = session.user.id;
  const payload = parsed.data;

  switch (payload.action) {
    case "bootstrap": {
      await mergeLocalStateIntoUser(env, userId, {
        radars: payload.radars,
        savedIds: payload.savedIds,
        hiddenIds: payload.hiddenIds,
        theme: payload.theme,
      });
      const state = await loadUserSyncState(env, userId);
      return Response.json({ ok: true, ...state }, { headers: NO_STORE });
    }
    case "toggle_job": {
      await setUserJobState(env, userId, payload.jobId, payload.state);
      return Response.json({ ok: true }, { headers: NO_STORE });
    }
    case "clear_hidden": {
      await clearUserHiddenJobs(env, userId);
      return Response.json({ ok: true }, { headers: NO_STORE });
    }
    case "add_radar": {
      await upsertUserRadar(env, userId, payload.radar);
      return Response.json({ ok: true }, { headers: NO_STORE });
    }
    case "delete_radar": {
      await deleteUserRadar(env, userId, payload.radarId);
      return Response.json({ ok: true }, { headers: NO_STORE });
    }
    case "set_theme": {
      await updateUserProfile(env, userId, { theme: payload.theme });
      return Response.json({ ok: true }, { headers: NO_STORE });
    }
    case "update_interests": {
      const interests = await saveUserInterests(env, userId, payload.interests);
      return Response.json({ ok: true, interests }, { headers: NO_STORE });
    }
  }
}
