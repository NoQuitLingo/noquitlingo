import type {
  LearningContextSurface,
  RegisteredLearningContextSource,
  RouteLearningContextFocus,
} from "./types";

const DOMAIN_BY_SURFACE_KIND: Record<string, string> = {
  route: "route",
  nav: "navigation",
  reading: "reading",
  media: "media",
  global_media: "media",
  sentence_study: "sentence_study",
  review: "review",
  pdf: "visual",
  comic: "visual",
  voice: "voice",
  scenario: "scenario",
};

export function getLearningContextDomainForSurface(
  surface: LearningContextSurface,
): string {
  return DOMAIN_BY_SURFACE_KIND[surface.kind] ?? surface.kind ?? "unknown";
}

function getSourceTime(source: RegisteredLearningContextSource): number {
  const time = Date.parse(source.surface.updatedAt || source.updatedAt);
  return Number.isFinite(time) ? time : 0;
}

export function compareLearningContextSources(
  a: RegisteredLearningContextSource,
  b: RegisteredLearningContextSource,
): number {
  const priorityDelta = b.surface.priority - a.surface.priority;
  if (priorityDelta !== 0) return priorityDelta;

  const timeDelta = getSourceTime(b) - getSourceTime(a);
  if (timeDelta !== 0) return timeDelta;

  return a.ownerId.localeCompare(b.ownerId);
}

function findBest(
  sources: RegisteredLearningContextSource[],
  predicate: (source: RegisteredLearningContextSource) => boolean,
): RegisteredLearningContextSource | undefined {
  return sources.filter(predicate).sort(compareLearningContextSources)[0];
}

function isGlobalMediaPlaying(
  source: RegisteredLearningContextSource,
): boolean {
  const focus = source.surface.focus;
  if (!focus || focus.type !== "global_media") return false;
  return "playback" in focus && Boolean(focus.playback?.isPlaying);
}

export function selectActiveLearningContextSource(
  sources: RegisteredLearningContextSource[],
): RegisteredLearningContextSource | undefined {
  const eligible = sources
    .filter((source) => source.surface.kind !== "route")
    .filter((source) => source.attention !== "stale");
  const foreground = eligible.filter(
    (source) => source.surface.kind !== "global_media",
  );

  return (
    findBest(
      foreground,
      (source) => source.role === "primary" && source.attention === "focused",
    ) ??
    findBest(
      foreground,
      (source) => source.role === "primary" && source.attention === "visible",
    ) ??
    findBest(foreground, (source) => source.role === "primary") ??
    findBest(foreground, (source) => source.surface.kind === "nav") ??
    findBest(
      eligible,
      (source) =>
        source.surface.kind === "global_media" &&
        source.role === "primary" &&
        (source.attention === "focused" || source.attention === "visible"),
    ) ??
    findBest(eligible, isGlobalMediaPlaying)
  );
}

export function selectActiveLearningContextSurface(
  sources: RegisteredLearningContextSource[],
): LearningContextSurface | undefined {
  return selectActiveLearningContextSource(sources)?.surface;
}

export function selectRouteLearningContextFocus(
  sources: RegisteredLearningContextSource[],
): RouteLearningContextFocus | undefined {
  const routeSource = findBest(
    sources,
    (source) =>
      source.surface.kind === "route" && source.surface.focus?.type === "route",
  );
  return routeSource?.surface.focus as RouteLearningContextFocus | undefined;
}
