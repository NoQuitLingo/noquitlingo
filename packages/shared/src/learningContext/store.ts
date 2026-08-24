import { DEFAULT_LEARNING_CONTEXT_LIMITS } from "./limits";
import { sanitizeLearningContextValueWithStats } from "./sanitize";
import {
  compareLearningContextSources,
  getLearningContextDomainForSurface,
  selectActiveLearningContextSurface,
  selectRouteLearningContextFocus,
} from "./selection";
import type {
  ContextEventV1,
  LearningContextAttention,
  LearningContextDebugStats,
  LearningContextEvent,
  LearningContextRole,
  LearningContextSnapshot,
  LearningContextSurface,
  LearningContextTransportSnapshot,
  RegisteredLearningContextSource,
} from "./types";

type StoreListener = () => void;

type UpsertLearningContextSourceInput =
  | LearningContextSurface
  | {
      surface: LearningContextSurface;
      role?: LearningContextRole;
      attention?: LearningContextAttention;
      domain?: string;
      signature?: string;
    };

interface LearningContextStoreState {
  sources: Map<string, RegisteredLearningContextSource>;
  recentEvents: LearningContextEvent[];
  cachedSnapshot: LearningContextSnapshot;
  revision: number;
  listeners: Set<StoreListener>;
  debugStats: LearningContextDebugStats;
}

const DEFAULT_ROLE_BY_KIND: Record<string, LearningContextRole> = {
  route: "ambient",
  nav: "primary",
  reading: "primary",
  media: "primary",
  global_media: "companion",
};

const DEFAULT_ATTENTION_BY_KIND: Record<string, LearningContextAttention> = {
  route: "visible",
  nav: "visible",
  reading: "focused",
  media: "focused",
  global_media: "background",
};

let eventCounter = 0;

function nowIso(): string {
  return new Date().toISOString();
}

function createInitialSnapshot(): LearningContextSnapshot {
  return Object.freeze({
    version: 1,
    updatedAt: nowIso(),
    surfaces: Object.freeze([]) as unknown as LearningContextSurface[],
    recentEvents: Object.freeze([]) as unknown as LearningContextEvent[],
  });
}

const storeState: LearningContextStoreState = {
  sources: new Map(),
  recentEvents: [],
  cachedSnapshot: createInitialSnapshot(),
  revision: 0,
  listeners: new Set(),
  debugStats: {
    revision: 0,
    sourceCount: 0,
    recentEventCount: 0,
  },
};

function freezeSnapshot(
  snapshot: LearningContextSnapshot,
): LearningContextSnapshot {
  snapshot.surfaces.forEach(Object.freeze);
  snapshot.recentEvents.forEach(Object.freeze);
  if (snapshot.route) Object.freeze(snapshot.route);
  if (snapshot.activeSurface) Object.freeze(snapshot.activeSurface);
  Object.freeze(snapshot.surfaces);
  Object.freeze(snapshot.recentEvents);
  return Object.freeze(snapshot);
}

function getDefaultRole(kind: string): LearningContextRole {
  return DEFAULT_ROLE_BY_KIND[kind] ?? "primary";
}

function getDefaultAttention(kind: string): LearningContextAttention {
  return DEFAULT_ATTENTION_BY_KIND[kind] ?? "visible";
}

function normalizeUpsertInput(
  ownerId: string,
  input: UpsertLearningContextSourceInput,
): RegisteredLearningContextSource {
  const raw =
    "surface" in input
      ? input
      : {
          surface: input,
        };
  const updatedAt = raw.surface.updatedAt || nowIso();
  const surface: LearningContextSurface = {
    ...raw.surface,
    id: raw.surface.id || ownerId,
    priority: Number.isFinite(raw.surface.priority) ? raw.surface.priority : 0,
    updatedAt,
  };

  return {
    ownerId,
    domain: raw.domain?.trim() || getLearningContextDomainForSurface(surface),
    surface,
    role: raw.role ?? getDefaultRole(surface.kind),
    attention: raw.attention ?? getDefaultAttention(surface.kind),
    signature: raw.signature,
    updatedAt,
  };
}

function rebuildSnapshot(
  reason: string,
  ownerId?: string,
  droppedFieldCount = 0,
) {
  const sources = Array.from(storeState.sources.values()).sort(
    compareLearningContextSources,
  );
  const surfaces = sources.map((source) => source.surface);
  const snapshot: LearningContextSnapshot = {
    version: 1,
    updatedAt: nowIso(),
    route: selectRouteLearningContextFocus(sources),
    activeSurface: selectActiveLearningContextSurface(sources),
    surfaces,
    recentEvents: storeState.recentEvents,
  };

  storeState.revision += 1;
  storeState.cachedSnapshot = freezeSnapshot(snapshot);
  storeState.debugStats = {
    revision: storeState.revision,
    sourceCount: storeState.sources.size,
    recentEventCount: storeState.recentEvents.length,
    lastUpdateReason: reason,
    lastUpdatedOwnerId: ownerId,
    lastDroppedFieldCount: droppedFieldCount,
    approximateSnapshotJsonSize: JSON.stringify(snapshot).length,
  };
}

function notifyListeners() {
  const listeners = Array.from(storeState.listeners);
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // LearningContext is observational. A broken listener must not affect
      // other subscribers or the learning flow that triggered the update.
    }
  }
}

function createEventId(): string {
  const cryptoLike = globalThis.crypto;
  if (cryptoLike && typeof cryptoLike.randomUUID === "function") {
    return cryptoLike.randomUUID();
  }
  eventCounter += 1;
  return `learning-context-event-${Date.now()}-${eventCounter}`;
}

export function upsertLearningContextSource(
  ownerId: string,
  input: UpsertLearningContextSourceInput,
): void {
  const normalizedOwnerId = ownerId.trim();
  if (!normalizedOwnerId) {
    return;
  }

  const nextSource = normalizeUpsertInput(normalizedOwnerId, input);
  const previous = storeState.sources.get(normalizedOwnerId);

  if (
    previous &&
    nextSource.signature &&
    previous.signature === nextSource.signature
  ) {
    return;
  }

  const sanitized =
    sanitizeLearningContextValueWithStats<RegisteredLearningContextSource>(
      nextSource,
    );
  storeState.sources.set(normalizedOwnerId, sanitized.value);
  rebuildSnapshot(
    "source.upsert",
    normalizedOwnerId,
    sanitized.droppedFieldCount,
  );
  notifyListeners();
}

export function removeLearningContextSource(ownerId: string): void {
  const normalizedOwnerId = ownerId.trim();
  if (!storeState.sources.delete(normalizedOwnerId)) {
    return;
  }

  rebuildSnapshot("source.remove", normalizedOwnerId);
  notifyListeners();
}

export function getLearningContextSnapshot(): LearningContextSnapshot {
  return storeState.cachedSnapshot;
}

export function subscribeLearningContext(listener: StoreListener): () => void {
  storeState.listeners.add(listener);
  return () => {
    storeState.listeners.delete(listener);
  };
}

export function emitLearningContextEvent(
  event: Omit<ContextEventV1, "id" | "observedAt"> & {
    id?: string;
    observedAt?: string;
  },
): void {
  const nextEvent: LearningContextEvent = {
    ...event,
    id: event.id || createEventId(),
    observedAt: event.observedAt || nowIso(),
  };
  const sanitized =
    sanitizeLearningContextValueWithStats<LearningContextEvent>(nextEvent);

  storeState.recentEvents = [sanitized.value, ...storeState.recentEvents].slice(
    0,
    DEFAULT_LEARNING_CONTEXT_LIMITS.recentEvents,
  );

  rebuildSnapshot(
    "event.emit",
    event.sourceId || event.surfaceId,
    sanitized.droppedFieldCount,
  );
  notifyListeners();
}

export function getLearningContextTransportSnapshot(): LearningContextTransportSnapshot {
  const sources = Array.from(storeState.sources.values()).sort(
    compareLearningContextSources,
  );
  return Object.freeze({
    revision: storeState.revision,
    sources: Object.freeze([
      ...sources,
    ]) as unknown as RegisteredLearningContextSource[],
    recentEvents: Object.freeze([
      ...storeState.recentEvents,
    ]) as unknown as ContextEventV1[],
    diagnostics: Object.freeze({
      droppedFieldCount: storeState.debugStats.lastDroppedFieldCount ?? 0,
      approximateJsonSize:
        storeState.debugStats.approximateSnapshotJsonSize ?? 0,
      lastUpdateReason: storeState.debugStats.lastUpdateReason,
    }),
  });
}

export function clearLearningContextForTest(): void {
  storeState.sources.clear();
  storeState.recentEvents = [];
  storeState.revision = 0;
  storeState.cachedSnapshot = createInitialSnapshot();
  storeState.debugStats = {
    revision: 0,
    sourceCount: 0,
    recentEventCount: 0,
  };
  storeState.listeners.clear();
}

export function getLearningContextDebugStatsForTestOrDev(): LearningContextDebugStats {
  return { ...storeState.debugStats };
}
