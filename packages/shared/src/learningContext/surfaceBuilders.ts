import {
  buildFocusedSentenceLearningContextFocus,
  buildMediaLearningContextFocus,
  buildReadingLearningContextFocus,
  buildVisualTextRegionLearningContextFocus,
  type BuildFocusedSentenceLearningContextFocusInput,
  type BuildMediaLearningContextFocusInput,
  type BuildReadingLearningContextFocusInput,
  type BuildVisualTextRegionLearningContextFocusInput,
} from "./builders";
import type {
  LearningContextPlatform,
  LearningContextResourceRef,
  LearningContextSceneKind,
  LearningContextSurface,
} from "./types";

interface BaseSurfaceInput {
  id: string;
  platform: LearningContextPlatform;
  title?: string;
  priority?: number;
  resource: LearningContextResourceRef;
  updatedAt?: string;
}

function buildBaseSurface(
  input: BaseSurfaceInput,
  kind: LearningContextSurface["kind"],
): Omit<LearningContextSurface, "focus"> {
  return {
    id: input.id,
    platform: input.platform,
    kind,
    title: input.title,
    priority: input.priority ?? 40,
    updatedAt: input.updatedAt || new Date().toISOString(),
    resource: input.resource,
  };
}

export interface CreateReadingLearningContextSurfaceInput
  extends BaseSurfaceInput, BuildReadingLearningContextFocusInput {}

export function createReadingLearningContextSurface(
  input: CreateReadingLearningContextSurfaceInput,
): LearningContextSurface | null {
  if (!input.id.trim() || !input.resource.id) return null;
  return {
    ...buildBaseSurface(input, "reading"),
    focus: buildReadingLearningContextFocus(input),
  };
}

export interface CreateMediaLearningContextSurfaceInput
  extends BaseSurfaceInput, BuildMediaLearningContextFocusInput {}

export function createMediaLearningContextSurface(
  input: CreateMediaLearningContextSurfaceInput,
): LearningContextSurface | null {
  if (!input.id.trim() || !input.resource.id) return null;
  return {
    ...buildBaseSurface(input, "media"),
    focus: buildMediaLearningContextFocus(input),
  };
}

export interface CreateFocusedSentenceLearningContextSurfaceInput
  extends BaseSurfaceInput, BuildFocusedSentenceLearningContextFocusInput {}

export function createFocusedSentenceLearningContextSurface(
  input: CreateFocusedSentenceLearningContextSurfaceInput,
): LearningContextSurface | null {
  if (!input.id.trim() || !input.resource.id) return null;
  return {
    ...buildBaseSurface(input, input.kind),
    focus: buildFocusedSentenceLearningContextFocus(input),
  };
}

export interface CreateVisualTextRegionLearningContextSurfaceInput
  extends BaseSurfaceInput, BuildVisualTextRegionLearningContextFocusInput {}

export function createVisualTextRegionLearningContextSurface(
  input: CreateVisualTextRegionLearningContextSurfaceInput,
): LearningContextSurface | null {
  if (!input.id.trim() || !input.resource.id) return null;
  return {
    ...buildBaseSurface(input, input.kind),
    focus: buildVisualTextRegionLearningContextFocus(input),
  };
}

export function getLearningContextResourceTypeForScene(
  kind: LearningContextSceneKind,
): LearningContextResourceRef["type"] {
  if (kind === "reading" || kind === "sentence_study") return "article";
  if (kind === "podcast") return "podcast_episode";
  if (kind === "audiobook") return "audiobook_chapter";
  if (kind === "review") return "review_set";
  return kind;
}
