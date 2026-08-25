import type { ActivityFactV1, RecentActivityPatternV1 } from "../types";

export const REPEATED_MEDIA_SEGMENT_WINDOW_MS = 40_000;
export const REPEATED_MEDIA_SEGMENT_THRESHOLD = 3;
export const REPEATED_MEDIA_SEGMENT_PATTERN_LIMIT = 12;

export interface RepeatedMediaSegmentPatternState {
  correlationKey: string;
  pattern: RecentActivityPatternV1;
}

type PatternFact = ActivityFactV1 & { producerId?: string };

function nonNegativeInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : null;
}

function nonNegativeSeconds(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : null;
}

function correlationKey(fact: PatternFact): string | null {
  const resourceId = fact.resource?.id?.trim();
  const resourceType = fact.resource?.type?.trim();
  if (!resourceId || !resourceType) return null;
  const producerId = fact.producerId || "local-runtime";
  if (fact.type === "media.playback_rewound.v1") {
    const targetBucketSec = nonNegativeSeconds(fact.payload?.targetBucketSec);
    if (targetBucketSec === null) return null;
    return [
      producerId,
      fact.sourceId,
      resourceType,
      resourceId,
      "range",
      String(targetBucketSec),
    ].join("|");
  }
  if (fact.type !== "media.segment_replayed.v1") return null;
  const segmentIndex = nonNegativeInteger(fact.payload?.segmentIndex);
  if (segmentIndex === null) return null;
  return [
    producerId,
    fact.sourceId,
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

function uniqueFacts(facts: PatternFact[]): PatternFact[] {
  const seen = new Set<string>();
  return facts.filter((fact) => {
    const key = `${fact.producerId || "local-runtime"}:${fact.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function reduceRepeatedMediaSegmentPatterns(
  facts: PatternFact[],
  previousStates: Map<string, RepeatedMediaSegmentPatternState>,
  nowMs: number,
): Map<string, RepeatedMediaSegmentPatternState> {
  const nextStates = new Map<string, RepeatedMediaSegmentPatternState>();
  const groups = new Map<string, PatternFact[]>();

  for (const fact of uniqueFacts(facts)) {
    if (
      fact.projection !== "pattern_input" &&
      fact.projection !== "recent_action_and_pattern"
    ) {
      continue;
    }
    const occurredAtMs = Date.parse(fact.occurredAt);
    if (
      !Number.isFinite(occurredAtMs) ||
      occurredAtMs > nowMs ||
      nowMs - occurredAtMs > REPEATED_MEDIA_SEGMENT_WINDOW_MS
    ) {
      continue;
    }
    const key = correlationKey(fact);
    if (!key) continue;
    const group = groups.get(key) ?? [];
    group.push(fact);
    groups.set(key, group);
  }

  for (const [key, groupedFacts] of groups) {
    groupedFacts.sort(
      (left, right) =>
        Date.parse(left.occurredAt) - Date.parse(right.occurredAt),
    );
    if (groupedFacts.length < REPEATED_MEDIA_SEGMENT_THRESHOLD) continue;

    const first = groupedFacts[0];
    const last = groupedFacts[groupedFacts.length - 1];
    if (!first || !last) continue;
    const factIds = Array.from(new Set(groupedFacts.map((fact) => fact.id)));
    const isRangeReplay = last.type === "media.playback_rewound.v1";
    const segmentIndex = nonNegativeInteger(last.payload?.segmentIndex) ?? 0;
    const segmentNumber =
      nonNegativeInteger(last.payload?.segmentNumber) ?? segmentIndex + 1;
    const targetBucketSec =
      nonNegativeSeconds(last.payload?.targetBucketSec) ?? 0;
    const lastOccurredAtMs = Date.parse(last.occurredAt);
    const triggers = Array.from(
      new Set(
        groupedFacts
          .map((fact) => fact.payload?.trigger)
          .filter((trigger): trigger is string => typeof trigger === "string"),
      ),
    );
    const previous = previousStates.get(key);
    const pattern: RecentActivityPatternV1 = {
      id:
        previous?.pattern.id ??
        `media-${isRangeReplay ? "range" : "segment"}-repeated-${stableHash(`${key}|${first.occurredAt}`)}`,
      kind: "pattern",
      type: isRangeReplay
        ? "media.range_repeated.v1"
        : "media.segment_repeated.v1",
      domain: "media",
      startedAt: first.occurredAt,
      updatedAt: last.occurredAt,
      expiresAt: new Date(
        lastOccurredAtMs + REPEATED_MEDIA_SEGMENT_WINDOW_MS,
      ).toISOString(),
      resource: last.resource,
      payload: {
        ...(isRangeReplay
          ? { startSec: targetBucketSec, endSec: targetBucketSec + 5 }
          : { segmentIndex, segmentNumber }),
        count: factIds.length,
        windowSeconds: REPEATED_MEDIA_SEGMENT_WINDOW_MS / 1000,
        triggers,
        rule: isRangeReplay
          ? "same_producer_source_resource_time_bucket"
          : "same_producer_source_resource_segment",
      },
    };
    nextStates.set(key, { correlationKey: key, pattern });
  }

  return new Map(
    Array.from(nextStates.entries())
      .sort(
        ([, left], [, right]) =>
          Date.parse(right.pattern.updatedAt) -
          Date.parse(left.pattern.updatedAt),
      )
      .slice(0, REPEATED_MEDIA_SEGMENT_PATTERN_LIMIT),
  );
}
