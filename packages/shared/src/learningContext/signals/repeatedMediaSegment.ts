import type { DerivedBehaviorSignalV1, HubContextEventV1 } from "../types";

export const REPEATED_MEDIA_SEGMENT_WINDOW_MS = 40_000;
export const REPEATED_MEDIA_SEGMENT_THRESHOLD = 3;
export const REPEATED_MEDIA_SEGMENT_SIGNAL_LIMIT = 12;

export interface RepeatedMediaSegmentSignalState {
  correlationKey: string;
  signal: DerivedBehaviorSignalV1;
}

function normalizeSegmentIndex(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : null;
}

function normalizeSeconds(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : null;
}

function eventCorrelationKey(event: HubContextEventV1): string | null {
  const resourceId = event.resource?.id?.trim();
  const resourceType = event.resource?.type?.trim();
  if (!resourceId || !resourceType) return null;
  if (event.type === "media.playback_rewound.v1") {
    const targetBucketSec = normalizeSeconds(event.payload?.targetBucketSec);
    if (targetBucketSec === null) return null;
    return [
      event.producerId,
      event.sourceId,
      resourceType,
      resourceId,
      "range",
      String(targetBucketSec),
    ].join("|");
  }
  if (event.type !== "media.segment_replayed.v1") return null;
  const segmentIndex = normalizeSegmentIndex(event.payload?.segmentIndex);
  if (segmentIndex === null) return null;
  return [
    event.producerId,
    event.sourceId,
    resourceType,
    resourceId,
    "segment",
    String(segmentIndex),
  ].join("|");
}

function stableHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

function uniqueEvents(events: HubContextEventV1[]): HubContextEventV1[] {
  const seen = new Set<string>();
  return events.filter((event) => {
    const key = `${event.producerId}:${event.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function reduceRepeatedMediaSegmentSignals(
  events: HubContextEventV1[],
  previousStates: Map<string, RepeatedMediaSegmentSignalState>,
  nowMs: number,
): Map<string, RepeatedMediaSegmentSignalState> {
  const nextStates = new Map<string, RepeatedMediaSegmentSignalState>();
  const groups = new Map<string, HubContextEventV1[]>();

  for (const event of uniqueEvents(events)) {
    const observedAtMs = Date.parse(event.observedAt);
    if (
      !Number.isFinite(observedAtMs) ||
      observedAtMs > nowMs ||
      nowMs - observedAtMs > REPEATED_MEDIA_SEGMENT_WINDOW_MS
    ) {
      continue;
    }
    const key = eventCorrelationKey(event);
    if (!key) continue;
    const group = groups.get(key) ?? [];
    group.push(event);
    groups.set(key, group);
  }

  for (const [key, groupedEvents] of groups) {
    groupedEvents.sort(
      (left, right) =>
        Date.parse(left.observedAt) - Date.parse(right.observedAt),
    );
    const previous = previousStates.get(key);
    if (groupedEvents.length < REPEATED_MEDIA_SEGMENT_THRESHOLD) {
      continue;
    }

    const first = groupedEvents[0];
    const last = groupedEvents[groupedEvents.length - 1];
    if (!first || !last) continue;
    const sourceEventIds = Array.from(
      new Set(groupedEvents.map((event) => event.id)),
    );
    const isRangeReplay = last.type === "media.playback_rewound.v1";
    const segmentIndex = normalizeSegmentIndex(last.payload?.segmentIndex) ?? 0;
    const segmentNumber =
      normalizeSegmentIndex(last.payload?.segmentNumber) ?? segmentIndex + 1;
    const targetBucketSec =
      normalizeSeconds(last.payload?.targetBucketSec) ?? 0;
    const lastObservedAtMs = Date.parse(last.observedAt);
    const triggers = Array.from(
      new Set(
        groupedEvents
          .map((event) => event.payload?.trigger)
          .filter((trigger): trigger is string => typeof trigger === "string"),
      ),
    );
    const signal: DerivedBehaviorSignalV1 = {
      id:
        previous?.signal.id ??
        `media-${isRangeReplay ? "range" : "segment"}-repeated-${stableHash(`${key}|${first.observedAt}`)}`,
      type: isRangeReplay
        ? "media.range_repeated.v1"
        : "media.segment_repeated.v1",
      domain: "media",
      classification: "derived",
      startedAt: first.observedAt,
      updatedAt: last.observedAt,
      expiresAt: new Date(
        lastObservedAtMs + REPEATED_MEDIA_SEGMENT_WINDOW_MS,
      ).toISOString(),
      sourceEventIds,
      resource: last.resource,
      payload: {
        ...(isRangeReplay
          ? { startSec: targetBucketSec, endSec: targetBucketSec + 5 }
          : { segmentIndex, segmentNumber }),
        count: sourceEventIds.length,
        windowSeconds: REPEATED_MEDIA_SEGMENT_WINDOW_MS / 1000,
        triggers,
        rule: isRangeReplay
          ? "same_producer_source_resource_time_bucket"
          : "same_producer_source_resource_segment",
      },
    };
    nextStates.set(key, { correlationKey: key, signal });
  }

  return new Map(
    Array.from(nextStates.entries())
      .sort(
        ([, left], [, right]) =>
          Date.parse(right.signal.updatedAt) -
          Date.parse(left.signal.updatedAt),
      )
      .slice(0, REPEATED_MEDIA_SEGMENT_SIGNAL_LIMIT),
  );
}
