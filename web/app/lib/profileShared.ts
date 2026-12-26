import type { PipelineStage } from "./pipeline";
import {
  buildDefaultCandidateProfile,
  computeProfileCompleteness,
  type SkillLevel,
} from "./matching";

export { buildDefaultCandidateProfile, computeProfileCompleteness };

export const MAX_CANDIDATE_PROFILES = 10;

export const SKILL_LEVELS: readonly SkillLevel[] = [
  "beginner",
  "familiar",
  "intermediate",
  "advanced",
];

export const PIPELINE_STAGES = [
  "discovered",
  "shortlisted",
  "applied",
  "assessment",
  "interviewing",
  "offer",
  "rejected",
] as const satisfies readonly PipelineStage[];
