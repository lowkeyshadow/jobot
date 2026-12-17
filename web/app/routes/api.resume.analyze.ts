import { eq } from "drizzle-orm";
import { getDb } from "../db/queries";
import { jobs } from "../db/schema";
import { verifySameOrigin } from "../lib/google-oauth";
import {
  computeProfileCompleteness,
  scoreJobForCandidate,
  type CandidateProfile,
} from "../lib/matching";
import { loadFeedbackAdjustments } from "../lib/feedback";
import { getDefaultCandidateProfile, listCandidateProfiles } from "../lib/profiles";
import {
  analyzeResumeForJob,
  parseResumeText,
  type ParsedResume,
} from "../lib/resumeAnalysis";
import { getSessionFromRequest } from "../lib/session";
import type { Route } from "./+types/api.resume.analyze";

const NO_STORE = { "cache-control": "no-store" } as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function applyResumeToProfile(
  profile: CandidateProfile,
  resumeText: string,
  parsed: ParsedResume,
): CandidateProfile {
  const next: CandidateProfile = {
    ...profile,
    resumeText,
    skills:
      parsed.skills.length > 0
        ? parsed.skills.map((name) => ({ name, level: "intermediate" }))
        : profile.skills,
    targetTitles:
      parsed.targetTitles.length > 0
        ? parsed.targetTitles
        : profile.targetTitles,
    educationLevel:
      parsed.educationLevel && parsed.educationLevel !== "unknown"
        ? parsed.educationLevel
        : profile.educationLevel,
    degree: parsed.degree || profile.degree,
    graduationYear: parsed.graduationYear ?? profile.graduationYear,
    yearsExperience:
      parsed.yearsExperience > 0
        ? parsed.yearsExperience
        : profile.yearsExperience,
    projects:
      parsed.projects.length > 0 ? parsed.projects : profile.projects,
    experience:
      parsed.internships.length > 0
        ? parsed.internships
        : profile.experience,
    links: { ...profile.links, ...parsed.links },
  };
  next.completeness = computeProfileCompleteness(next);
  return next;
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

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json(
      { error: "invalid_json" },
      { status: 400, headers: NO_STORE },
    );
  }
  if (!isRecord(body)) {
    return Response.json(
      { error: "invalid_json" },
      { status: 400, headers: NO_STORE },
    );
  }

  const rawJobId = body.jobId ?? body.job_id;
  const jobId = typeof rawJobId === "string" ? rawJobId.trim() : "";
  if (!jobId) {
    return Response.json(
      { error: "missing_job_id" },
      { status: 400, headers: NO_STORE },
    );
  }

  const rows = await getDb(env.DB)
    .select()
    .from(jobs)
    .where(eq(jobs.id, jobId))
    .limit(1);
  const job = rows[0];
  if (!job) {
    return Response.json(
      { error: "job_not_found" },
      { status: 404, headers: NO_STORE },
    );
  }

  const rawProfileId = body.profileId ?? body.profile_id;
  let profile: CandidateProfile;
  if (typeof rawProfileId === "string" && rawProfileId.trim()) {
    const profiles = await listCandidateProfiles(env, session.user.id);
    const match = profiles.find((entry) => entry.id === rawProfileId.trim());
    if (!match) {
      return Response.json(
        { error: "profile_not_found" },
        { status: 404, headers: NO_STORE },
      );
    }
    profile = match;
  } else {
    profile = await getDefaultCandidateProfile(env, session.user.id);
  }

  const rawResume = body.resumeText ?? body.resume_text;
  let parsedResume: ParsedResume | undefined;
  let effectiveProfile = profile;
  if (typeof rawResume === "string" && rawResume.trim()) {
    parsedResume = parseResumeText(rawResume);
    effectiveProfile = applyResumeToProfile(
      profile,
      rawResume.slice(0, 20_000),
      parsedResume,
    );
  }

  const analysis = analyzeResumeForJob(effectiveProfile, job);
  const adjustments = await loadFeedbackAdjustments(env, session.user.id);
  const match = scoreJobForCandidate(job, effectiveProfile, {
    feedbackAdjustments: adjustments,
  });

  return Response.json(
    {
      ok: true,
      jobId,
      profileId: profile.id,
      analysis,
      match,
      ...(parsedResume ? { parsedResume } : {}),
    },
    { headers: NO_STORE },
  );
}
