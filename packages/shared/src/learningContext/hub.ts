import { DEFAULT_LEARNING_CONTEXT_LIMITS } from "./limits";
import {
  compareLearningContextSources,
  selectActiveLearningContextSource,
  selectRouteLearningContextFocus,
} from "./selection";
import {
  reduceRepeatedMediaSegmentSignals,
  type RepeatedMediaSegmentSignalState,
} from "./signals/repeatedMediaSegment";
import type { ContextProducerFrameRejectionReason } from "./transport";
import type {
  ContextHubDiagnosticsV1,
  ContextHubProducerStateV1,
  ContextHubSnapshotV1,
  ContextProducerFrameV1,
  HubContextEventV1,
  HubLearningContextSourceV1,
} from "./types";

interface InternalProducerState {
  id: string;
  instanceId: string;
  platform: string;
  version?: string;
  lastSeq: number;
  lastSeenAtMs: number;
  health: "active" | "stale" | "disconnected";
  sources: HubLearningContextSourceV1[];
  sequenceGapCount: number;
  droppedFrameCount: number;
  sanitizerDroppedFieldCount: number;
}

export interface ContextHubOptions {
  staleAfterMs?: number;
  coverageGapDelayMs?: number;
  maxProducers?: number;
  maxRetiredInstancesPerProducer?: number;
}

export type ContextHubIngestResult =
  | {
      accepted: true;
      sequenceGap?: number;
      instanceReset?: boolean;
    }
  | {
      accepted: false;
      reason: "out_of_order" | "retired_instance" | "producer_limit";
    };

export interface ContextHub {
  ingest: (
    frame: ContextProducerFrameV1,
    receivedAtMs?: number,
  ) => ContextHubIngestResult;
  recordRejectedFrame: (
    reason: ContextProducerFrameRejectionReason,
    receivedAtMs?: number,
  ) => void;
  disconnectProducer: (
    producerId: string,
    instanceId?: string,
    receivedAtMs?: number,
  ) => void;
  getSnapshot: (nowMs?: number) => ContextHubSnapshotV1;
  tick: (nowMs?: number) => void;
  subscribe: (listener: (snapshot: ContextHubSnapshotV1) => void) => () => void;
  reset: () => void;
}

const DEFAULT_STALE_AFTER_MS = 15_000;
const DEFAULT_COVERAGE_GAP_DELAY_MS = 1_000;
const DEFAULT_PRODUCER_LIMIT = 16;
const DEFAULT_RETIRED_INSTANCES_PER_PRODUCER_LIMIT = 16;
const EVENT_DEDUPE_LIMIT = 240;

function resolvePositiveLimit(value: number | undefined, fallback: number) {
  return Number.isSafeInteger(value) && Number(value) > 0
    ? Number(value)
    : fallback;
}

function createDiagnostics(): ContextHubDiagnosticsV1 {
  return {
    rejectedFrameCount: 0,
    sizeRejectionCount: 0,
    producerLimitFrameCount: 0,
    duplicateFrameCount: 0,
    retiredInstanceFrameCount: 0,
    sequenceGapCount: 0,
    droppedEventCount: 0,
    sanitizerDroppedFieldCount: 0,
  };
}

export function createContextHub(options: ContextHubOptions = {}): ContextHub {
  const staleAfterMs = options.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
  const coverageGapDelayMs =
    options.coverageGapDelayMs ?? DEFAULT_COVERAGE_GAP_DELAY_MS;
  const maxProducers = resolvePositiveLimit(
    options.maxProducers,
    DEFAULT_PRODUCER_LIMIT,
  );
  const maxRetiredInstancesPerProducer = resolvePositiveLimit(
    options.maxRetiredInstancesPerProducer,
    DEFAULT_RETIRED_INSTANCES_PER_PRODUCER_LIMIT,
  );
  const producers = new Map<string, InternalProducerState>();
  const retiredInstances = new Map<string, string[]>();
  const eventDedupe = new Set<string>();
  const eventDedupeOrder: string[] = [];
  const listeners = new Set<(snapshot: ContextHubSnapshotV1) => void>();
  let recentEvents: HubContextEventV1[] = [];
  let signalStates = new Map<string, RepeatedMediaSegmentSignalState>();
  let diagnostics = createDiagnostics();
  let coverageDetectedAtMs: number | null = null;
  let coverageGapKey: string | null = null;

  const rememberEvent = (key: string) => {
    eventDedupe.add(key);
    eventDedupeOrder.push(key);
    while (eventDedupeOrder.length > EVENT_DEDUPE_LIMIT) {
      const oldest = eventDedupeOrder.shift();
      if (oldest) eventDedupe.delete(oldest);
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

  const buildSnapshot = (nowMs: number): ContextHubSnapshotV1 => {
    expireStale(nowMs);
    signalStates = reduceRepeatedMediaSegmentSignals(
      recentEvents,
      signalStates,
      nowMs,
    );

    const sources = Array.from(producers.values())
      .filter((producer) => producer.health === "active")
      .flatMap((producer) => producer.sources)
      .sort(compareLearningContextSources);
    const activeSource = selectActiveLearningContextSource(sources) as
      | HubLearningContextSourceV1
      | undefined;
    const route = selectRouteLearningContextFocus(sources);
    const hasDomainSource = sources.some(
      (entry) => entry.surface.kind !== "route" && entry.attention !== "stale",
    );
    const expectedDetailSourceId = sources
      .map((entry) => {
        const coverage = entry.surface.metadata?.contextCoverage;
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
              entry.surface.id === expectedDetailSourceId),
        )
      : true;
    const coverageKind = !route
      ? undefined
      : !hasDomainSource
        ? ("route_only" as const)
        : !hasExpectedDetailSource
          ? ("missing_detail_source" as const)
          : undefined;
    const hasCoverageGap = coverageKind !== undefined;
    const nextCoverageGapKey = hasCoverageGap
      ? `${route?.pathname || "unknown"}:${coverageKind}:${expectedDetailSourceId || ""}`
      : null;
    if (hasCoverageGap) {
      if (coverageGapKey !== nextCoverageGapKey) {
        coverageDetectedAtMs = nowMs;
        coverageGapKey = nextCoverageGapKey;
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
      generatedAt: new Date(nowMs).toISOString(),
      activeSource,
      route,
      sources,
      recentEvents: [...recentEvents],
      derivedSignals: Array.from(signalStates.values()).map(
        (state) => state.signal,
      ),
      producers: Array.from(producers.values())
        .map<ContextHubProducerStateV1>((producer) => ({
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
        .sort((left, right) => left.id.localeCompare(right.id)),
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
            ? `当前旅程尚未捕获到详细 Context Source：${expectedDetailSourceId}`
            : "当前页面仅捕获到路由，尚无领域 Context"
          : undefined,
      },
    };
  };

  const notify = (nowMs: number) => {
    const snapshot = buildSnapshot(nowMs);
    for (const listener of Array.from(listeners)) {
      try {
        listener(snapshot);
      } catch {
        // Context is observational; a consumer cannot break other consumers.
      }
    }
  };

  const ingest = (
    frame: ContextProducerFrameV1,
    receivedAtMs = Date.now(),
  ): ContextHubIngestResult => {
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
        const producerRetired = retiredInstances.get(producerId) ?? [];
        const priorIndex = producerRetired.indexOf(producer.instanceId);
        if (priorIndex >= 0) producerRetired.splice(priorIndex, 1);
        producerRetired.push(producer.instanceId);
        while (producerRetired.length > maxRetiredInstancesPerProducer) {
          producerRetired.shift();
        }
        retiredInstances.set(producerId, producerRetired);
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
      producer.sources = frame.sources.map((entry) => ({
        ...entry,
        producerId,
        producerInstanceId: producer!.instanceId,
        receivedAt,
      }));

      for (const event of frame.recentEvents) {
        const dedupeKey = `${producerId}:${event.id}`;
        if (eventDedupe.has(dedupeKey)) continue;
        rememberEvent(dedupeKey);
        recentEvents.push({
          ...event,
          producerId,
          producerInstanceId: producer.instanceId,
          receivedAt,
        });
      }
      recentEvents.sort(
        (left, right) =>
          Date.parse(right.observedAt) - Date.parse(left.observedAt) ||
          Date.parse(right.receivedAt) - Date.parse(left.receivedAt),
      );
      if (recentEvents.length > DEFAULT_LEARNING_CONTEXT_LIMITS.recentEvents) {
        diagnostics.droppedEventCount +=
          recentEvents.length - DEFAULT_LEARNING_CONTEXT_LIMITS.recentEvents;
        recentEvents = recentEvents.slice(
          0,
          DEFAULT_LEARNING_CONTEXT_LIMITS.recentEvents,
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
      if (!producer || (instanceId && producer.instanceId !== instanceId))
        return;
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
      eventDedupe.clear();
      eventDedupeOrder.splice(0);
      recentEvents = [];
      signalStates.clear();
      diagnostics = createDiagnostics();
      coverageDetectedAtMs = null;
      coverageGapKey = null;
      notify(Date.now());
    },
  };
}
