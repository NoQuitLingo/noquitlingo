import { DEFAULT_CURRENT_ACTIVITY_LIMITS } from "./limits";
import {
  reduceRepeatedMediaSegmentPatterns,
  type RepeatedMediaSegmentPatternState,
} from "./patterns/repeatedMediaSegment";
import {
  compareActivitySources,
  selectCompanionActivitySources,
  selectPrimaryActivitySource,
  selectRouteActivityState,
  toActivitySnapshot,
} from "./selection";
import type { ActivityProducerFrameRejectionReason } from "./transport";
import type {
  ActivityHubDiagnosticsV1,
  ActivityHubProducerStateV1,
  ActivityHubSnapshotV1,
  ActivityProducerFrameV1,
  CurrentActivityContextV1,
  HubActivityFactV1,
  HubActivitySourceV1,
  RecentActivityActionV1,
  RecentActivityItemV1,
} from "./types";

interface InternalProducerState {
  id: string;
  instanceId: string;
  platform: string;
  version?: string;
  lastSeq: number;
  lastSeenAtMs: number;
  health: "active" | "stale" | "disconnected";
  sources: HubActivitySourceV1[];
  sequenceGapCount: number;
  droppedFrameCount: number;
  sanitizerDroppedFieldCount: number;
}

export interface ActivityHubOptions {
  staleAfterMs?: number;
  coverageGapDelayMs?: number;
  maxProducers?: number;
  maxRetiredInstancesPerProducer?: number;
}

export type ActivityHubIngestResult =
  | { accepted: true; sequenceGap?: number; instanceReset?: boolean }
  | {
      accepted: false;
      reason: "out_of_order" | "retired_instance" | "producer_limit";
    };

export interface ActivityHub {
  ingest: (
    frame: ActivityProducerFrameV1,
    receivedAtMs?: number,
  ) => ActivityHubIngestResult;
  recordRejectedFrame: (
    reason: ActivityProducerFrameRejectionReason,
    receivedAtMs?: number,
  ) => void;
  disconnectProducer: (
    producerId: string,
    instanceId?: string,
    receivedAtMs?: number,
  ) => void;
  getSnapshot: (nowMs?: number) => ActivityHubSnapshotV1;
  tick: (nowMs?: number) => void;
  subscribe: (
    listener: (snapshot: ActivityHubSnapshotV1) => void,
  ) => () => void;
  reset: () => void;
}

const DEFAULT_STALE_AFTER_MS = 15_000;
const DEFAULT_COVERAGE_GAP_DELAY_MS = 1_000;
const DEFAULT_PRODUCER_LIMIT = 16;
const DEFAULT_RETIRED_INSTANCE_LIMIT = 16;
const FACT_DEDUPE_LIMIT = 240;
const DIRECT_ACTION_TTL_MS = 5 * 60_000;
const INTERNAL_FACT_TTL_MS = DIRECT_ACTION_TTL_MS;

function positiveLimit(value: number | undefined, fallback: number): number {
  return Number.isSafeInteger(value) && Number(value) > 0
    ? Number(value)
    : fallback;
}

function initialDiagnostics(): ActivityHubDiagnosticsV1 {
  return {
    rejectedFrameCount: 0,
    sizeRejectionCount: 0,
    producerLimitFrameCount: 0,
    duplicateFrameCount: 0,
    retiredInstanceFrameCount: 0,
    sequenceGapCount: 0,
    droppedFactCount: 0,
    sanitizerDroppedFieldCount: 0,
    invalidFactCount: 0,
  };
}

function projectRecentAction(
  fact: HubActivityFactV1,
  nowMs: number,
): RecentActivityActionV1 | undefined {
  if (
    fact.projection !== "recent_action" &&
    fact.projection !== "recent_action_and_pattern"
  ) {
    return undefined;
  }
  const occurredAt = Date.parse(fact.occurredAt);
  const expiresAt = Number.isFinite(occurredAt)
    ? occurredAt + DIRECT_ACTION_TTL_MS
    : nowMs;
  if (expiresAt <= nowMs) return undefined;
  return {
    id: `action:${fact.producerId}:${fact.id}`,
    kind: "action",
    type: fact.type,
    domain: fact.domain,
    startedAt: fact.occurredAt,
    updatedAt: fact.occurredAt,
    expiresAt: new Date(expiresAt).toISOString(),
    resource: fact.resource,
    payload: fact.payload,
  };
}

export function createActivityHub(
  options: ActivityHubOptions = {},
): ActivityHub {
  const staleAfterMs = options.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
  const coverageGapDelayMs =
    options.coverageGapDelayMs ?? DEFAULT_COVERAGE_GAP_DELAY_MS;
  const maxProducers = positiveLimit(
    options.maxProducers,
    DEFAULT_PRODUCER_LIMIT,
  );
  const maxRetiredInstances = positiveLimit(
    options.maxRetiredInstancesPerProducer,
    DEFAULT_RETIRED_INSTANCE_LIMIT,
  );
  const producers = new Map<string, InternalProducerState>();
  const retiredInstances = new Map<string, string[]>();
  const factDedupe = new Set<string>();
  const factDedupeOrder: string[] = [];
  const listeners = new Set<(snapshot: ActivityHubSnapshotV1) => void>();
  let recentFacts: HubActivityFactV1[] = [];
  let patternStates = new Map<string, RepeatedMediaSegmentPatternState>();
  let diagnostics = initialDiagnostics();
  let coverageDetectedAtMs: number | null = null;
  let coverageGapKey: string | null = null;
  let contextRevision = 0;

  const rememberFact = (key: string) => {
    factDedupe.add(key);
    factDedupeOrder.push(key);
    while (factDedupeOrder.length > FACT_DEDUPE_LIMIT) {
      const oldest = factDedupeOrder.shift();
      if (oldest) factDedupe.delete(oldest);
    }
  };

  const expireStale = (nowMs: number) => {
    for (const producer of producers.values()) {
      if (
        producer.health === "active" &&
        nowMs - producer.lastSeenAtMs >= staleAfterMs
      ) {
        producer.health = "stale";
        producer.sources = [];
      }
    }
  };

  const buildSnapshot = (nowMs: number): ActivityHubSnapshotV1 => {
    expireStale(nowMs);
    recentFacts = recentFacts.filter((fact) => {
      const occurredAtMs = Date.parse(fact.occurredAt);
      return (
        Number.isFinite(occurredAtMs) &&
        occurredAtMs + INTERNAL_FACT_TTL_MS > nowMs
      );
    });
    patternStates = reduceRepeatedMediaSegmentPatterns(
      recentFacts,
      patternStates,
      nowMs,
    );
    const sources = Array.from(producers.values())
      .filter((producer) => producer.health === "active")
      .flatMap((producer) => producer.sources)
      .sort(compareActivitySources);
    const primarySource = selectPrimaryActivitySource(sources);
    const companionSources = selectCompanionActivitySources(
      sources,
      primarySource,
      DEFAULT_CURRENT_ACTIVITY_LIMITS.companions,
    );
    const recentItems = [
      ...recentFacts
        .map((fact) => projectRecentAction(fact, nowMs))
        .filter(
          (value): value is RecentActivityActionV1 => value !== undefined,
        ),
      ...Array.from(patternStates.values()).map((entry) => entry.pattern),
    ]
      .filter(
        (item): item is RecentActivityItemV1 =>
          !item.expiresAt || Date.parse(item.expiresAt) > nowMs,
      )
      .sort(
        (left, right) =>
          Date.parse(right.updatedAt) - Date.parse(left.updatedAt) ||
          (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
      )
      .slice(0, DEFAULT_CURRENT_ACTIVITY_LIMITS.recentItems);
    const staleSourceIds = Array.from(producers.values())
      .filter((producer) => producer.health !== "active")
      .flatMap((producer) =>
        producer.sources.length > 0
          ? producer.sources.map((source) => source.ownerId)
          : [producer.id],
      );
    const generatedAt = new Date(nowMs).toISOString();
    const context: CurrentActivityContextV1 = {
      version: 1,
      revision: contextRevision,
      generatedAt,
      ongoing: {
        primary: primarySource ? toActivitySnapshot(primarySource) : undefined,
        companions: companionSources.map((source) =>
          toActivitySnapshot(source),
        ),
      },
      recent: recentItems,
      freshness: {
        updatedAt: generatedAt,
        stale: staleSourceIds.length > 0,
        staleSourceIds,
      },
    };

    const route = selectRouteActivityState(sources);
    const hasDomainSource = sources.some(
      (entry) => entry.contribution.state?.type !== "route",
    );
    const expectedDetailSourceId = sources
      .map((entry) => {
        const coverage = entry.contribution.metadata?.activityCoverage;
        if (!coverage || typeof coverage !== "object") return undefined;
        const expected = (coverage as Record<string, unknown>)
          .expectedDetailSourceId;
        return typeof expected === "string" && expected.trim()
          ? expected.trim()
          : undefined;
      })
      .find(Boolean);
    const hasExpectedDetailSource = expectedDetailSourceId
      ? sources.some(
          (entry) =>
            entry.attention !== "stale" &&
            (entry.ownerId === expectedDetailSourceId ||
              entry.contribution.id === expectedDetailSourceId),
        )
      : true;
    const coverageKind = !route
      ? undefined
      : !hasDomainSource
        ? ("route_only" as const)
        : !hasExpectedDetailSource
          ? ("missing_detail_source" as const)
          : undefined;
    const nextGapKey = coverageKind
      ? `${route?.pathname || "unknown"}:${coverageKind}:${expectedDetailSourceId || ""}`
      : null;
    if (coverageKind) {
      if (coverageGapKey !== nextGapKey) {
        coverageDetectedAtMs = nowMs;
        coverageGapKey = nextGapKey;
      }
    } else {
      coverageDetectedAtMs = null;
      coverageGapKey = null;
    }
    const coverageActive =
      coverageDetectedAtMs !== null &&
      nowMs - coverageDetectedAtMs >= coverageGapDelayMs;

    return {
      version: 1,
      generatedAt,
      context,
      sources,
      recentFacts: [...recentFacts],
      patterns: Array.from(patternStates.values()).map(
        (entry) => entry.pattern,
      ),
      producers: Array.from(producers.values())
        .map<ActivityHubProducerStateV1>((producer) => ({
          id: producer.id,
          instanceId: producer.instanceId,
          platform: producer.platform,
          version: producer.version,
          lastSeq: producer.lastSeq,
          lastSeenAt: new Date(producer.lastSeenAtMs).toISOString(),
          health: producer.health,
          sourceCount: producer.sources.length,
          sequenceGapCount: producer.sequenceGapCount,
          droppedFrameCount: producer.droppedFrameCount,
          sanitizerDroppedFieldCount: producer.sanitizerDroppedFieldCount,
        }))
        .sort((left, right) =>
          left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
        ),
      diagnostics: { ...diagnostics },
      coverageGap: {
        active: coverageActive,
        kind: coverageKind,
        detectedAt:
          coverageDetectedAtMs === null
            ? undefined
            : new Date(coverageDetectedAtMs).toISOString(),
        routePathname: route?.pathname,
        expectedSourceId: expectedDetailSourceId,
        message: coverageActive
          ? coverageKind === "missing_detail_source"
            ? `当前旅程尚未捕获到 Activity Source：${expectedDetailSourceId}`
            : "当前页面仅捕获到路由，尚无领域 Activity"
          : undefined,
      },
    };
  };

  const notify = (nowMs: number) => {
    contextRevision += 1;
    const snapshot = buildSnapshot(nowMs);
    for (const listener of Array.from(listeners)) {
      try {
        listener(snapshot);
      } catch {
        // Activity Context is observational; Consumers are isolated.
      }
    }
  };

  const ingest = (
    frame: ActivityProducerFrameV1,
    receivedAtMs = Date.now(),
  ): ActivityHubIngestResult => {
    const producerId = frame.producer.id;
    const retired = retiredInstances.get(producerId);
    if (retired?.includes(frame.producer.instanceId)) {
      diagnostics.retiredInstanceFrameCount += 1;
      diagnostics.rejectedFrameCount += 1;
      diagnostics.lastRejectionReason = "retired_instance";
      notify(receivedAtMs);
      return { accepted: false, reason: "retired_instance" };
    }

    const previous = producers.get(producerId);
    if (!previous && producers.size >= maxProducers) {
      diagnostics.producerLimitFrameCount += 1;
      diagnostics.rejectedFrameCount += 1;
      diagnostics.lastRejectionReason = "producer_limit";
      notify(receivedAtMs);
      return { accepted: false, reason: "producer_limit" };
    }

    let producer = previous;
    let instanceReset = false;
    if (!producer || producer.instanceId !== frame.producer.instanceId) {
      if (producer) {
        const retiredForProducer = retiredInstances.get(producerId) ?? [];
        const previousIndex = retiredForProducer.indexOf(producer.instanceId);
        if (previousIndex >= 0) retiredForProducer.splice(previousIndex, 1);
        retiredForProducer.push(producer.instanceId);
        while (retiredForProducer.length > maxRetiredInstances) {
          retiredForProducer.shift();
        }
        retiredInstances.set(producerId, retiredForProducer);
        instanceReset = true;
      }
      producer = {
        id: producerId,
        instanceId: frame.producer.instanceId,
        platform: frame.producer.platform,
        version: frame.producer.version,
        lastSeq: 0,
        lastSeenAtMs: receivedAtMs,
        health: "active",
        sources: [],
        sequenceGapCount: previous?.sequenceGapCount ?? 0,
        droppedFrameCount: previous?.droppedFrameCount ?? 0,
        sanitizerDroppedFieldCount: previous?.sanitizerDroppedFieldCount ?? 0,
      };
      producers.set(producerId, producer);
    }

    if (frame.seq <= producer.lastSeq) {
      producer.droppedFrameCount += 1;
      diagnostics.duplicateFrameCount += 1;
      diagnostics.rejectedFrameCount += 1;
      diagnostics.lastRejectionReason = "out_of_order";
      notify(receivedAtMs);
      return { accepted: false, reason: "out_of_order" };
    }

    const previousSeq = producer.lastSeq;
    const sequenceGap = Math.max(0, frame.seq - previousSeq - 1);
    if (sequenceGap > 0 && previousSeq > 0) {
      producer.sequenceGapCount += sequenceGap;
      diagnostics.sequenceGapCount += sequenceGap;
    }
    producer.lastSeq = frame.seq;
    producer.lastSeenAtMs = receivedAtMs;
    producer.health = frame.kind === "disconnect" ? "disconnected" : "active";
    const droppedFieldCount = frame.diagnostics?.droppedFieldCount ?? 0;
    producer.sanitizerDroppedFieldCount += droppedFieldCount;
    diagnostics.sanitizerDroppedFieldCount += droppedFieldCount;

    if (frame.kind === "disconnect") {
      producer.sources = [];
    } else if (frame.kind === "snapshot") {
      const receivedAt = new Date(receivedAtMs).toISOString();
      producer.sources = frame.sources.map((source) => ({
        ...source,
        producerId,
        producerInstanceId: producer!.instanceId,
        receivedAt,
      }));
      for (const fact of frame.recentFacts) {
        const dedupeKey = `${producerId}:${fact.id}`;
        if (factDedupe.has(dedupeKey)) continue;
        rememberFact(dedupeKey);
        recentFacts.push({
          ...fact,
          producerId,
          producerInstanceId: producer.instanceId,
          receivedAt,
        });
      }
      recentFacts.sort(
        (left, right) =>
          Date.parse(right.occurredAt) - Date.parse(left.occurredAt) ||
          Date.parse(right.receivedAt) - Date.parse(left.receivedAt),
      );
      if (recentFacts.length > DEFAULT_CURRENT_ACTIVITY_LIMITS.recentFacts) {
        diagnostics.droppedFactCount +=
          recentFacts.length - DEFAULT_CURRENT_ACTIVITY_LIMITS.recentFacts;
        recentFacts = recentFacts.slice(
          0,
          DEFAULT_CURRENT_ACTIVITY_LIMITS.recentFacts,
        );
      }
    }

    notify(receivedAtMs);
    return {
      accepted: true,
      sequenceGap: sequenceGap > 0 && previousSeq > 0 ? sequenceGap : undefined,
      instanceReset: instanceReset || undefined,
    };
  };

  return {
    ingest,
    recordRejectedFrame(reason, receivedAtMs = Date.now()) {
      diagnostics.rejectedFrameCount += 1;
      diagnostics.lastRejectionReason = reason;
      if (reason === "frame_too_large") diagnostics.sizeRejectionCount += 1;
      notify(receivedAtMs);
    },
    disconnectProducer(producerId, instanceId, receivedAtMs = Date.now()) {
      const producer = producers.get(producerId);
      if (!producer || (instanceId && producer.instanceId !== instanceId)) {
        return;
      }
      producer.health = "disconnected";
      producer.sources = [];
      producer.lastSeenAtMs = receivedAtMs;
      notify(receivedAtMs);
    },
    getSnapshot(nowMs = Date.now()) {
      return buildSnapshot(nowMs);
    },
    tick(nowMs = Date.now()) {
      notify(nowMs);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    reset() {
      producers.clear();
      retiredInstances.clear();
      factDedupe.clear();
      factDedupeOrder.splice(0);
      recentFacts = [];
      patternStates.clear();
      diagnostics = initialDiagnostics();
      coverageDetectedAtMs = null;
      coverageGapKey = null;
      contextRevision = 0;
      notify(Date.now());
    },
  };
}
