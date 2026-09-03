import { resetPodcastBackgroundTasks } from "./domains/podcastTaskStore";
import { resetSemanticBackgroundTasks } from "./domains/semanticTaskStore";
import { DEFAULT_CURRENT_ACTIVITY_LIMITS } from "./limits";
import {
  reduceRepeatedMediaSegmentPatterns,
  type RepeatedMediaSegmentPatternState,
} from "./patterns/repeatedMediaSegment";
import { sanitizeCurrentActivityValueWithStats } from "./sanitize";
import {
  compareActivitySources,
  selectCompanionActivitySources,
  selectPrimaryActivitySource,
  toActivitySnapshot,
} from "./selection";
import type {
  ActivityAttention,
  ActivityContributionV1,
  ActivityFactV1,
  ActivityRole,
  CurrentActivityContextV1,
  CurrentActivityDebugStats,
  CurrentActivityTransportSnapshotV1,
  RecentActivityActionV1,
  RecentActivityItemV1,
  RegisteredActivitySourceV1,
} from "./types";

type StoreListener = () => void;

export type UpsertActivitySourceInput =
  | ActivityContributionV1
  | {
      contribution: ActivityContributionV1;
      role?: ActivityRole;
      attention?: ActivityAttention;
      signature?: string;
    };

interface CurrentActivityStoreState {
  sources: Map<string, RegisteredActivitySourceV1>;
  recentFacts: ActivityFactV1[];
  factIds: Set<string>;
  patternStates: Map<string, RepeatedMediaSegmentPatternState>;
  cachedContext: CurrentActivityContextV1;
  revision: number;
  listeners: Set<StoreListener>;
  debugStats: CurrentActivityDebugStats;
  runtimeEpoch: number;
}

const DIRECT_ACTION_TTL_MS = 5 * 60_000;
const INTERNAL_FACT_TTL_MS = DIRECT_ACTION_TTL_MS;

const DEFAULT_ROLE_BY_ACTIVITY: Record<string, ActivityRole> = {
  route: "ambient",
  navigating: "primary",
  reading: "primary",
  listening: "companion",
};

const DEFAULT_ATTENTION_BY_ACTIVITY: Record<string, ActivityAttention> = {
  route: "visible",
  navigating: "visible",
  reading: "focused",
  listening: "background",
};

function nowIso(nowMs = Date.now()): string {
  return new Date(nowMs).toISOString();
}

function createInitialContext(): CurrentActivityContextV1 {
  const generatedAt = nowIso();
  return Object.freeze({
    version: 1,
    revision: 0,
    generatedAt,
    ongoing: Object.freeze({
      companions: Object.freeze(
        [],
      ) as unknown as CurrentActivityContextV1["ongoing"]["companions"],
    }),
    recent: Object.freeze([]) as unknown as CurrentActivityContextV1["recent"],
    freshness: Object.freeze({
      updatedAt: generatedAt,
      stale: false,
      staleSourceIds: Object.freeze([]) as unknown as string[],
    }),
  });
}

let expiryTimer: ReturnType<typeof setTimeout> | undefined;

const state: CurrentActivityStoreState = {
  sources: new Map(),
  recentFacts: [],
  factIds: new Set(),
  patternStates: new Map(),
  cachedContext: createInitialContext(),
  revision: 0,
  listeners: new Set(),
  debugStats: {
    revision: 0,
    sourceCount: 0,
    recentFactCount: 0,
    recentItemCount: 0,
  },
  runtimeEpoch: 0,
};

function projectRecentAction(
  fact: ActivityFactV1,
): RecentActivityActionV1 | undefined {
  if (
    fact.projection !== "recent_action" &&
    fact.projection !== "recent_action_and_pattern"
  ) {
    return undefined;
  }
  const occurredAtMs = Date.parse(fact.occurredAt);
  return {
    id: `action:${fact.id}`,
    kind: "action",
    type: fact.type,
    domain: fact.domain,
    startedAt: fact.occurredAt,
    updatedAt: fact.occurredAt,
    expiresAt: Number.isFinite(occurredAtMs)
      ? new Date(occurredAtMs + DIRECT_ACTION_TTL_MS).toISOString()
      : undefined,
    resource: fact.resource,
    payload: fact.payload,
  };
}

function clearExpiryTimer(): void {
  if (expiryTimer === undefined) return;
  clearTimeout(expiryTimer);
  expiryTimer = undefined;
}

function scheduleExpiryRefresh(nowMs: number): void {
  clearExpiryTimer();
  const recentItemExpiry = state.cachedContext.recent.reduce(
    (earliest, item) => {
      if (!item.expiresAt) return earliest;
      const expiresAtMs = Date.parse(item.expiresAt);
      return Number.isFinite(expiresAtMs) && expiresAtMs > nowMs
        ? Math.min(earliest, expiresAtMs)
        : earliest;
    },
    Number.POSITIVE_INFINITY,
  );
  const factExpiry = state.recentFacts.reduce((earliest, fact) => {
    const occurredAtMs = Date.parse(fact.occurredAt);
    const expiresAtMs = occurredAtMs + INTERNAL_FACT_TTL_MS;
    return Number.isFinite(expiresAtMs) && expiresAtMs > nowMs
      ? Math.min(earliest, expiresAtMs)
      : earliest;
  }, Number.POSITIVE_INFINITY);
  const nextExpiry = Math.min(recentItemExpiry, factExpiry);
  if (!Number.isFinite(nextExpiry)) return;
  expiryTimer = setTimeout(
    () => {
      expiryTimer = undefined;
      refreshCurrentActivity();
    },
    Math.min(2_147_483_647, Math.max(1, nextExpiry - nowMs)),
  );
  (
    expiryTimer as ReturnType<typeof setTimeout> & { unref?: () => void }
  ).unref?.();
}

function deepFreeze<T>(value: T): T {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) {
    return value;
  }
  for (const child of Object.values(value as Record<string, unknown>)) {
    deepFreeze(child);
  }
  return Object.freeze(value);
}

function freezeContext(context: CurrentActivityContextV1) {
  return deepFreeze(context);
}

function rebuildContext(
  reason: string,
  ownerId?: string,
  droppedFieldCount = 0,
  nowMs = Date.now(),
): void {
  state.recentFacts = state.recentFacts.filter((fact) => {
    const occurredAtMs = Date.parse(fact.occurredAt);
    return (
      Number.isFinite(occurredAtMs) &&
      occurredAtMs + INTERNAL_FACT_TTL_MS > nowMs
    );
  });
  state.factIds = new Set(state.recentFacts.map((entry) => entry.id));
  const sources = Array.from(state.sources.values()).sort(
    compareActivitySources,
  );
  const primarySource = selectPrimaryActivitySource(sources);
  const companionSources = selectCompanionActivitySources(
    sources,
    primarySource,
    DEFAULT_CURRENT_ACTIVITY_LIMITS.companions,
  );
  state.patternStates = reduceRepeatedMediaSegmentPatterns(
    state.recentFacts,
    state.patternStates,
    nowMs,
  );
  const recentItems = [
    ...state.recentFacts.map(projectRecentAction).filter(Boolean),
    ...Array.from(state.patternStates.values()).map((entry) => entry.pattern),
  ]
    .filter((item): item is RecentActivityItemV1 => {
      if (!item) return false;
      return !item.expiresAt || Date.parse(item.expiresAt) > nowMs;
    })
    .sort(
      (left, right) =>
        Date.parse(right.updatedAt) - Date.parse(left.updatedAt) ||
        (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
    )
    .slice(0, DEFAULT_CURRENT_ACTIVITY_LIMITS.recentItems);
  const staleSourceIds = sources
    .filter((source) => source.attention === "stale")
    .map((source) => source.ownerId);

  state.revision += 1;
  const generatedAt = nowIso(nowMs);
  state.cachedContext = freezeContext({
    version: 1,
    revision: state.revision,
    generatedAt,
    ongoing: {
      primary: primarySource ? toActivitySnapshot(primarySource) : undefined,
      companions: companionSources.map((source) => toActivitySnapshot(source)),
    },
    recent: recentItems,
    freshness: {
      updatedAt: generatedAt,
      stale: staleSourceIds.length > 0,
      staleSourceIds,
    },
  });
  state.debugStats = {
    revision: state.revision,
    sourceCount: state.sources.size,
    recentFactCount: state.recentFacts.length,
    recentItemCount: recentItems.length,
    lastUpdateReason: reason,
    lastUpdatedOwnerId: ownerId,
    lastDroppedFieldCount: droppedFieldCount,
    approximateContextJsonSize: JSON.stringify(state.cachedContext).length,
  };
  scheduleExpiryRefresh(nowMs);
}

function notifyListeners(): void {
  for (const listener of Array.from(state.listeners)) {
    try {
      listener();
    } catch {
      // Activity perception is observational; one Consumer cannot break others.
    }
  }
}

function normalizeSource(
  ownerId: string,
  input: UpsertActivitySourceInput,
): RegisteredActivitySourceV1 {
  const raw = "contribution" in input ? input : { contribution: input };
  const updatedAt = raw.contribution.updatedAt || nowIso();
  const contribution: ActivityContributionV1 = {
    ...raw.contribution,
    id: raw.contribution.id || ownerId,
    priority: Number.isFinite(raw.contribution.priority)
      ? raw.contribution.priority
      : 0,
    updatedAt,
  };
  return {
    ownerId,
    contribution,
    role:
      raw.role ?? DEFAULT_ROLE_BY_ACTIVITY[contribution.activity] ?? "primary",
    attention:
      raw.attention ??
      DEFAULT_ATTENTION_BY_ACTIVITY[contribution.activity] ??
      "visible",
    signature: raw.signature,
    updatedAt,
  };
}

export function upsertActivitySource(
  ownerId: string,
  input: UpsertActivitySourceInput,
): void {
  const normalizedOwnerId = ownerId.trim();
  if (!normalizedOwnerId) return;
  const next = normalizeSource(normalizedOwnerId, input);
  const previous = state.sources.get(normalizedOwnerId);
  if (previous && next.signature && previous.signature === next.signature) {
    return;
  }
  const sanitized =
    sanitizeCurrentActivityValueWithStats<RegisteredActivitySourceV1>(next);
  state.sources.set(normalizedOwnerId, sanitized.value);
  rebuildContext(
    "source.upsert",
    normalizedOwnerId,
    sanitized.droppedFieldCount,
  );
  notifyListeners();
}

export function removeActivitySource(ownerId: string): void {
  const normalizedOwnerId = ownerId.trim();
  if (!state.sources.delete(normalizedOwnerId)) return;
  rebuildContext("source.remove", normalizedOwnerId);
  notifyListeners();
}

/** Internal domain publication API. UI modules must use domain capabilities. */
export function recordActivityFact(fact: ActivityFactV1): void {
  if (state.factIds.has(fact.id)) return;
  const sanitized = sanitizeCurrentActivityValueWithStats<ActivityFactV1>(fact);
  state.factIds.add(sanitized.value.id);
  state.recentFacts = [sanitized.value, ...state.recentFacts].slice(
    0,
    DEFAULT_CURRENT_ACTIVITY_LIMITS.recentFacts,
  );
  state.factIds = new Set(state.recentFacts.map((entry) => entry.id));
  rebuildContext("fact.record", fact.sourceId, sanitized.droppedFieldCount);
  notifyListeners();
}

export function getCurrentActivityContext(): CurrentActivityContextV1 {
  return state.cachedContext;
}

export function subscribeCurrentActivity(listener: StoreListener): () => void {
  state.listeners.add(listener);
  return () => state.listeners.delete(listener);
}

export function refreshCurrentActivity(nowMs = Date.now()): void {
  rebuildContext("clock.tick", undefined, 0, nowMs);
  notifyListeners();
}

export function getCurrentActivityRuntimeEpoch(): number {
  return state.runtimeEpoch;
}

export function resetCurrentActivityRuntime(): void {
  resetPodcastBackgroundTasks();
  resetSemanticBackgroundTasks();
  state.sources.clear();
  state.recentFacts = [];
  state.factIds.clear();
  state.patternStates.clear();
  state.runtimeEpoch += 1;
  rebuildContext("runtime.reset");
  notifyListeners();
}

export function getCurrentActivityTransportSnapshot(): CurrentActivityTransportSnapshotV1 {
  const sources = Array.from(state.sources.values()).sort(
    compareActivitySources,
  );
  return Object.freeze({
    revision: state.revision,
    sources: Object.freeze([
      ...sources,
    ]) as unknown as RegisteredActivitySourceV1[],
    recentFacts: Object.freeze([
      ...state.recentFacts,
    ]) as unknown as ActivityFactV1[],
    diagnostics: Object.freeze({
      droppedFieldCount: state.debugStats.lastDroppedFieldCount ?? 0,
      approximateJsonSize: state.debugStats.approximateContextJsonSize ?? 0,
      lastUpdateReason: state.debugStats.lastUpdateReason,
    }),
  });
}

export function clearCurrentActivityForTest(): void {
  resetPodcastBackgroundTasks();
  resetSemanticBackgroundTasks();
  clearExpiryTimer();
  state.sources.clear();
  state.recentFacts = [];
  state.factIds.clear();
  state.patternStates.clear();
  state.runtimeEpoch += 1;
  state.revision = 0;
  state.cachedContext = createInitialContext();
  state.debugStats = {
    revision: 0,
    sourceCount: 0,
    recentFactCount: 0,
    recentItemCount: 0,
  };
  state.listeners.clear();
}

export function getCurrentActivityDebugStatsForTestOrDev(): CurrentActivityDebugStats {
  return { ...state.debugStats };
}
