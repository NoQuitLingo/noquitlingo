import { selectLatestReadingLookupHistory } from "./builders";
import { mergeLearningContextLimits } from "./limits";
import { sanitizeLearningContextValue } from "./sanitize";
import type {
  GlobalMediaLearningContextFocus,
  ContextHubSnapshotV1,
  DerivedBehaviorSignalV1,
  LearningContextAIPayload,
  LearningContextEvent,
  LearningContextLimits,
  LearningContextSnapshot,
  LearningContextSurface,
  MediaLearningContextFocus,
  NavLearningContextFocus,
  ReadingLearningContextFocus,
  SerializedLearningContextEventForAI,
  SerializedDerivedBehaviorSignalForAI,
  SerializedSurfaceForAI,
} from "./types";

function truncateString(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, Math.max(0, maxChars - 1))}…`;
}

function boundFocus(
  focus: LearningContextSurface["focus"],
  limits: LearningContextLimits,
): LearningContextSurface["focus"] {
  if (!focus) return undefined;

  if (focus.type === "nav") {
    const navFocus = focus as NavLearningContextFocus;
    return {
      ...navFocus,
      continueItems: navFocus.continueItems.slice(
        0,
        limits.dashboardContinueItems,
      ),
      sourcePreviews: navFocus.sourcePreviews.slice(
        0,
        limits.dashboardSourcePreviews,
      ),
    };
  }

  if (focus.type === "reading") {
    const readingFocus = focus as ReadingLearningContextFocus;
    return {
      ...readingFocus,
      sentences: readingFocus.sentences.slice(0, limits.readingSentences),
      recentLookups: selectLatestReadingLookupHistory(
        readingFocus.recentLookups,
      ),
    };
  }

  if (focus.type === "media") {
    const mediaFocus = focus as MediaLearningContextFocus;
    return {
      ...mediaFocus,
      surroundingSegments: mediaFocus.surroundingSegments.slice(
        0,
        limits.mediaSegments,
      ),
      studyBasket: mediaFocus.studyBasket
        ? {
            count: mediaFocus.studyBasket.count,
            recentItems: mediaFocus.studyBasket.recentItems.slice(0, 5),
          }
        : undefined,
    };
  }

  if (focus.type === "global_media") {
    const globalMediaFocus = focus as GlobalMediaLearningContextFocus;
    return {
      ...globalMediaFocus,
      liveCaption: globalMediaFocus.liveCaption
        ? {
            partialText: globalMediaFocus.liveCaption.partialText,
            recentText: globalMediaFocus.liveCaption.recentText?.slice(0, 5),
          }
        : undefined,
      queue: globalMediaFocus.queue
        ? {
            ...globalMediaFocus.queue,
            items: globalMediaFocus.queue.items.slice(
              0,
              Math.min(8, limits.genericArrayItems),
            ),
          }
        : undefined,
    };
  }

  return focus;
}

function serializeSurface(
  surface: LearningContextSurface,
  limits: LearningContextLimits,
  role?: SerializedSurfaceForAI["role"],
  attention?: SerializedSurfaceForAI["attention"],
): SerializedSurfaceForAI {
  return sanitizeLearningContextValue<SerializedSurfaceForAI>(
    {
      kind: surface.kind,
      title: surface.title,
      resource: surface.resource,
      focus: boundFocus(surface.focus, limits),
      role,
      attention,
    },
    { limits },
  );
}

function serializeDerivedSignals(
  signals: DerivedBehaviorSignalV1[],
  limits: LearningContextLimits,
): SerializedDerivedBehaviorSignalForAI[] {
  return signals.slice(0, limits.derivedSignals).map((signal) =>
    sanitizeLearningContextValue<SerializedDerivedBehaviorSignalForAI>(
      {
        type: signal.type,
        domain: signal.domain,
        classification: signal.classification,
        startedAt: signal.startedAt,
        updatedAt: signal.updatedAt,
        expiresAt: signal.expiresAt,
        resource: signal.resource,
        payload: signal.payload,
      },
      { limits },
    ),
  );
}

function isSameHubSource(
  source: ContextHubSnapshotV1["sources"][number],
  activeSource: ContextHubSnapshotV1["activeSource"],
): boolean {
  return Boolean(
    activeSource &&
    source.ownerId === activeSource.ownerId &&
    source.producerId === activeSource.producerId &&
    source.producerInstanceId === activeSource.producerInstanceId,
  );
}

function hasCurrentGlobalMedia(surface: LearningContextSurface): boolean {
  if (surface.kind !== "global_media") return false;
  const focus = surface.focus;
  return Boolean(
    focus &&
    focus.type === "global_media" &&
    "currentEpisode" in focus &&
    focus.currentEpisode?.id,
  );
}

function shouldIncludeCompanion(surface: LearningContextSurface): boolean {
  if (surface.kind === "route") return false;
  if (surface.kind === "global_media") {
    return hasCurrentGlobalMedia(surface);
  }
  return true;
}

function eventMatchesActive(
  event: LearningContextEvent,
  active?: LearningContextSurface,
): boolean {
  if (!active) return false;
  if (event.surfaceId && event.surfaceId === active.id) return true;
  const eventResource = event.resource;
  const activeResource = active.resource;
  if (!eventResource || !activeResource) return false;
  return Boolean(
    eventResource.id &&
    activeResource.id &&
    eventResource.type === activeResource.type &&
    eventResource.id === activeResource.id,
  );
}

function serializeEvents(
  events: LearningContextEvent[],
  active: LearningContextSurface | undefined,
  limits: LearningContextLimits,
): SerializedLearningContextEventForAI[] {
  const ordered = [
    ...events.filter((event) => eventMatchesActive(event, active)),
    ...events.filter((event) => !eventMatchesActive(event, active)),
  ];
  const deduped: LearningContextEvent[] = [];
  const seen = new Set<string>();

  for (const event of ordered) {
    if (seen.has(event.id)) continue;
    seen.add(event.id);
    deduped.push(event);
    if (deduped.length >= limits.recentEvents) break;
  }

  return deduped.map((event) =>
    sanitizeLearningContextValue<SerializedLearningContextEventForAI>(
      {
        type: event.type,
        domain: event.domain,
        observedAt: event.observedAt,
        sourceId: event.sourceId,
        surfaceId: event.surfaceId,
        resource: event.resource,
        payload: event.payload,
      },
      { limits },
    ),
  );
}

function applyTextBudget<T>(value: T, maxTextChars: number): T {
  let remaining = Math.max(0, maxTextChars);

  const visit = (entry: unknown): unknown => {
    if (entry == null) return entry;
    if (typeof entry === "string") {
      const next = truncateString(entry, remaining);
      remaining = Math.max(0, remaining - next.length);
      return next;
    }
    if (Array.isArray(entry)) {
      return entry.map(visit);
    }
    if (typeof entry === "object") {
      const output: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(entry)) {
        output[key] = visit(item);
      }
      return output;
    }
    return entry;
  };

  return visit(value) as T;
}

export function serializeLearningContextForAI(
  snapshot: LearningContextSnapshot,
  limitsInput: Partial<LearningContextLimits> = {},
): LearningContextAIPayload {
  const limits = mergeLearningContextLimits(limitsInput);
  const activeSurface = snapshot.activeSurface;
  const active = activeSurface
    ? serializeSurface(activeSurface, limits)
    : undefined;
  const companions = snapshot.surfaces
    .filter((surface) => surface.id !== activeSurface?.id)
    .filter(shouldIncludeCompanion)
    .slice(0, 6)
    .map((surface) => serializeSurface(surface, limits));

  const payload = sanitizeLearningContextValue<LearningContextAIPayload>(
    {
      version: 1,
      generatedAt: new Date().toISOString(),
      route: snapshot.route,
      active,
      companions,
      derivedSignals: [],
      recentEvents: serializeEvents(
        snapshot.recentEvents,
        activeSurface,
        limits,
      ),
    },
    { limits },
  );

  return applyTextBudget(payload, limits.aiPayloadTextChars);
}

export function serializeContextHubForAI(
  snapshot: ContextHubSnapshotV1,
  limitsInput: Partial<LearningContextLimits> = {},
): LearningContextAIPayload {
  const limits = mergeLearningContextLimits(limitsInput);
  const activeSource = snapshot.activeSource;
  const active = activeSource
    ? serializeSurface(
        activeSource.surface,
        limits,
        activeSource.role,
        activeSource.attention,
      )
    : undefined;
  const companions = snapshot.sources
    .filter((source) => !isSameHubSource(source, activeSource))
    .filter((source) => shouldIncludeCompanion(source.surface))
    .slice(0, 6)
    .map((source) =>
      serializeSurface(source.surface, limits, source.role, source.attention),
    );

  const payload = sanitizeLearningContextValue<LearningContextAIPayload>(
    {
      version: 1,
      generatedAt: new Date().toISOString(),
      route: snapshot.route,
      active,
      companions,
      derivedSignals: serializeDerivedSignals(snapshot.derivedSignals, limits),
      recentEvents: serializeEvents(
        snapshot.recentEvents,
        activeSource?.surface,
        limits,
      ),
    },
    { limits },
  );

  return applyTextBudget(payload, limits.aiPayloadTextChars);
}
