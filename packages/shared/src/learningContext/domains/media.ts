import type { LearningContextResourceRef } from "../types";
import { createDomainContextEvent } from "./eventFactory";

export type MediaReplayTrigger =
  | "button"
  | "keyboard"
  | "touch"
  | "seek"
  | "loop"
  | "programmatic";

interface MediaEventBaseInput {
  sourceId: string;
  surfaceId?: string;
  resource: LearningContextResourceRef;
  observedAt?: string;
  id?: string;
}

interface MediaLookupInput extends MediaEventBaseInput {
  term: string;
  sentenceIndex?: number;
  sentence?: string;
  keyWord?: string;
  startSec?: number;
  endSec?: number;
}

interface MediaSentenceEventInput extends MediaEventBaseInput {
  sentenceIndex: number;
  sentence?: string;
  startSec?: number;
  endSec?: number;
  sourceRef?: string;
  details?: Record<string, unknown>;
}

export interface MediaSegmentReplayedInput extends MediaEventBaseInput {
  segmentIndex: number;
  startSec?: number;
  endSec?: number;
  trigger: MediaReplayTrigger;
  triggerDetail?: string;
}

export interface MediaPlaybackRewoundInput extends MediaEventBaseInput {
  fromSec: number;
  toSec: number;
  trigger: "seek" | "skip" | "keyboard" | "touch" | "programmatic";
  triggerDetail?: string;
}

function normalizeSegmentIndex(value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new TypeError("segmentIndex must be a non-negative number.");
  }
  return Math.floor(value);
}

function normalizeOptionalSegmentIndex(
  value: number | undefined,
): number | undefined {
  return value === undefined ? undefined : normalizeSegmentIndex(value);
}

function normalizeOptionalSeconds(
  value: number | undefined,
): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

export const mediaContext = {
  events: {
    lookup(input: MediaLookupInput) {
      const term = input.term.trim();
      if (!term) throw new TypeError("term must be a non-empty string.");
      return createDomainContextEvent({
        id: input.id,
        type: "media.lookup.v1",
        domain: "media",
        observedAt: input.observedAt,
        sourceId: input.sourceId,
        surfaceId: input.surfaceId,
        resource: input.resource,
        payload: {
          term,
          sentenceIndex: normalizeOptionalSegmentIndex(input.sentenceIndex),
          sentence: input.sentence?.trim() || undefined,
          keyWord: input.keyWord?.trim() || undefined,
          startSec: normalizeOptionalSeconds(input.startSec),
          endSec: normalizeOptionalSeconds(input.endSec),
        },
      });
    },
    bookmarkSentence(input: MediaSentenceEventInput) {
      return createMediaSentenceEvent("media.bookmark_sentence.v1", input);
    },
    markUnclear(input: MediaSentenceEventInput) {
      return createMediaSentenceEvent("media.unclear_mark.v1", input);
    },
    segmentReplayed(input: MediaSegmentReplayedInput) {
      const segmentIndex = normalizeSegmentIndex(input.segmentIndex);
      return createDomainContextEvent({
        id: input.id,
        type: "media.segment_replayed.v1",
        domain: "media",
        observedAt: input.observedAt,
        sourceId: input.sourceId,
        surfaceId: input.surfaceId,
        resource: input.resource,
        payload: {
          segmentIndex,
          segmentNumber: segmentIndex + 1,
          startSec: normalizeOptionalSeconds(input.startSec),
          endSec: normalizeOptionalSeconds(input.endSec),
          trigger: input.trigger,
          triggerDetail: input.triggerDetail?.trim() || undefined,
        },
      });
    },
    playbackRewound(input: MediaPlaybackRewoundInput) {
      const fromSec = normalizeOptionalSeconds(input.fromSec);
      const toSec = normalizeOptionalSeconds(input.toSec);
      if (fromSec === undefined || toSec === undefined || toSec >= fromSec) {
        throw new TypeError(
          "playback rewind requires finite seconds with toSec before fromSec.",
        );
      }
      const targetBucketSec = Math.floor(toSec / 5) * 5;
      return createDomainContextEvent({
        id: input.id,
        type: "media.playback_rewound.v1",
        domain: "media",
        observedAt: input.observedAt,
        sourceId: input.sourceId,
        surfaceId: input.surfaceId,
        resource: input.resource,
        payload: {
          fromSec,
          toSec,
          rewindSec: fromSec - toSec,
          targetBucketSec,
          trigger: input.trigger,
          triggerDetail: input.triggerDetail?.trim() || undefined,
        },
      });
    },
  },
} as const;

function createMediaSentenceEvent(
  type: "media.bookmark_sentence.v1" | "media.unclear_mark.v1",
  input: MediaSentenceEventInput,
) {
  const sentenceIndex = normalizeSegmentIndex(input.sentenceIndex);
  return createDomainContextEvent({
    id: input.id,
    type,
    domain: "media",
    observedAt: input.observedAt,
    sourceId: input.sourceId,
    surfaceId: input.surfaceId,
    resource: input.resource,
    payload: {
      ...input.details,
      sentenceIndex,
      segmentNumber: sentenceIndex + 1,
      sentence: input.sentence?.trim() || undefined,
      startSec: normalizeOptionalSeconds(input.startSec),
      endSec: normalizeOptionalSeconds(input.endSec),
      sourceRef: input.sourceRef?.trim() || undefined,
    },
  });
}
