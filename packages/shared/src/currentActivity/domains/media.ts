import type { ActivityResourceRef } from "../types";
import { defineActivityDomain } from "./definition";
import { publishDomainActivityFact } from "./factFactory";

export type MediaReplayTrigger =
  "button" | "keyboard" | "touch" | "seek" | "loop" | "programmatic";

interface MediaFactBaseInput {
  sourceId: string;
  resource: ActivityResourceRef;
  occurredAt?: string;
  id?: string;
}

interface MediaLookupInput extends MediaFactBaseInput {
  term: string;
  sentenceIndex?: number;
  sentence?: string;
  keyWord?: string;
  startSec?: number;
  endSec?: number;
}

interface MediaSentenceInput extends MediaFactBaseInput {
  sentenceIndex: number;
  sentence?: string;
  startSec?: number;
  endSec?: number;
  sourceRef?: string;
  details?: Record<string, unknown>;
}

export interface MediaSegmentReplayedInput extends MediaFactBaseInput {
  segmentIndex: number;
  startSec?: number;
  endSec?: number;
  trigger: MediaReplayTrigger;
  triggerDetail?: string;
}

export interface MediaSubtitleRevealedInput extends MediaFactBaseInput {
  segmentIndex: number;
  startSec?: number;
  endSec?: number;
  trigger: "pointer" | "keyboard";
}

export interface MediaPlaybackRewoundInput extends MediaFactBaseInput {
  fromSec: number;
  toSec: number;
  trigger: "seek" | "skip" | "keyboard" | "touch" | "programmatic" | "native";
  triggerDetail?: string;
}

export const mediaActivityDefinition = defineActivityDomain({
  domain: "media",
  facts: {
    subtitleRevealed: {
      type: "media.subtitle_revealed.v1",
      projection: "recent_action",
      analytics: "none",
      privacy: "identifier_only",
      test: "a hidden transcript row is explicitly revealed without seeking",
    },
    lookupOpened: {
      type: "media.lookup_opened.v1",
      projection: "recent_action",
      analytics: "specialized_pipeline",
      privacy: "local_content",
      test: "media lookup opens from a confirmed selection",
    },
    sentenceBookmarked: {
      type: "media.sentence_bookmarked.v1",
      projection: "recent_action",
      analytics: "evidence_owned",
      privacy: "local_content",
      test: "bookmark fact follows accepted mutation",
    },
    unclearMarked: {
      type: "media.unclear_marked.v1",
      projection: "recent_action",
      analytics: "evidence_owned",
      privacy: "local_content",
      test: "unclear fact follows accepted mutation",
    },
    segmentReplayed: {
      type: "media.segment_replayed.v1",
      projection: "recent_action_and_pattern",
      analytics: "emit",
      privacy: "identifier_only",
      test: "replay is recorded after the applied seek",
    },
    playbackRewound: {
      type: "media.playback_rewound.v1",
      projection: "recent_action_and_pattern",
      analytics: "emit",
      privacy: "identifier_only",
      test: "rewind is recorded after the applied seek",
    },
  },
  capabilities: {
    subtitleReveal: {
      projection: "ongoing_and_recent",
      authority: "accepted manual reveal of a masked transcript row",
      platforms: ["web", "desktop"],
      factKeys: ["subtitleRevealed"],
      coverage: "contract",
      test: "reveal retains its target independently of the playing segment; visibility is bounded",
    },
    focusedPlayback: {
      projection: "ongoing",
      authority: "confirmed player state and active transcript segment",
      platforms: ["web", "mobile", "desktop"],
      factKeys: [],
      coverage: "journey",
      test: "playback, transcript focus, mode, and basket remain bounded",
    },
    contextualLookup: {
      projection: "ongoing_and_recent",
      authority: "confirmed media selection and opened lookup surface",
      platforms: ["web", "mobile", "desktop"],
      factKeys: ["lookupOpened"],
      coverage: "journey",
      test: "lookup retains media target, segment, range, and term",
    },
    sentenceBookmark: {
      projection: "ongoing_and_recent",
      authority: "accepted Study Basket mutation",
      platforms: ["web", "mobile", "desktop"],
      factKeys: ["sentenceBookmarked"],
      coverage: "journey",
      test: "bookmark publication follows accepted membership change",
    },
    unclearMark: {
      projection: "ongoing_and_recent",
      authority: "accepted unclear-mark mutation",
      platforms: ["web", "mobile", "desktop"],
      factKeys: ["unclearMarked"],
      coverage: "journey",
      test: "unclear publication follows accepted membership change",
    },
    segmentReplay: {
      projection: "ongoing_and_recent",
      authority: "applied segment seek",
      platforms: ["web", "mobile", "desktop"],
      factKeys: ["segmentReplayed"],
      coverage: "journey",
      test: "replay action and bounded repeat Pattern use the same applied seek",
    },
    playbackRewind: {
      projection: "ongoing_and_recent",
      authority: "applied backward seek",
      platforms: ["web", "mobile", "desktop"],
      factKeys: ["playbackRewound"],
      coverage: "journey",
      test: "rewind records exact before and accepted target positions",
    },
    progressSync: {
      projection: "none",
      authority: "content progress persistence",
      platforms: ["web", "mobile", "desktop"],
      factKeys: [],
      coverage: "none",
      test: "autosave does not create direct actions",
      reason:
        "High-frequency persistence is represented by current playback state rather than Recent activity.",
    },
  },
} as const);

function segmentIndex(value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new TypeError("segmentIndex must be non-negative.");
  }
  return Math.floor(value);
}

function optionalSeconds(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

function mediaSentenceFact(
  key: "sentenceBookmarked" | "unclearMarked",
  input: MediaSentenceInput,
) {
  const index = segmentIndex(input.sentenceIndex);
  return publishDomainActivityFact({
    definition: mediaActivityDefinition.facts[key],
    domain: "media",
    sourceId: input.sourceId,
    resource: input.resource,
    occurredAt: input.occurredAt,
    id: input.id,
    payload: {
      ...input.details,
      sentenceIndex: index,
      segmentNumber: index + 1,
      sentence: input.sentence?.trim() || undefined,
      startSec: optionalSeconds(input.startSec),
      endSec: optionalSeconds(input.endSec),
      sourceRef: input.sourceRef?.trim() || undefined,
    },
  });
}

export const mediaActivity = {
  subtitleRevealed(input: MediaSubtitleRevealedInput) {
    const index = segmentIndex(input.segmentIndex);
    return publishDomainActivityFact({
      definition: mediaActivityDefinition.facts.subtitleRevealed,
      domain: "media",
      sourceId: input.sourceId,
      resource: input.resource,
      occurredAt: input.occurredAt,
      id: input.id,
      payload: {
        segmentIndex: index,
        segmentNumber: index + 1,
        startSec: optionalSeconds(input.startSec),
        endSec: optionalSeconds(input.endSec),
        trigger: input.trigger,
      },
    });
  },
  lookupOpened(input: MediaLookupInput) {
    const term = input.term.trim();
    if (!term) throw new TypeError("term must be non-empty.");
    return publishDomainActivityFact({
      definition: mediaActivityDefinition.facts.lookupOpened,
      domain: "media",
      sourceId: input.sourceId,
      resource: input.resource,
      occurredAt: input.occurredAt,
      id: input.id,
      payload: {
        term,
        sentenceIndex:
          input.sentenceIndex === undefined
            ? undefined
            : segmentIndex(input.sentenceIndex),
        sentence: input.sentence?.trim() || undefined,
        keyWord: input.keyWord?.trim() || undefined,
        startSec: optionalSeconds(input.startSec),
        endSec: optionalSeconds(input.endSec),
      },
    });
  },
  sentenceBookmarked(input: MediaSentenceInput) {
    return mediaSentenceFact("sentenceBookmarked", input);
  },
  unclearMarked(input: MediaSentenceInput) {
    return mediaSentenceFact("unclearMarked", input);
  },
  segmentReplayed(input: MediaSegmentReplayedInput) {
    const index = segmentIndex(input.segmentIndex);
    return publishDomainActivityFact({
      definition: mediaActivityDefinition.facts.segmentReplayed,
      domain: "media",
      sourceId: input.sourceId,
      resource: input.resource,
      occurredAt: input.occurredAt,
      id: input.id,
      payload: {
        segmentIndex: index,
        segmentNumber: index + 1,
        startSec: optionalSeconds(input.startSec),
        endSec: optionalSeconds(input.endSec),
        trigger: input.trigger,
        triggerDetail: input.triggerDetail?.trim() || undefined,
      },
    });
  },
  playbackRewound(input: MediaPlaybackRewoundInput) {
    const fromSec = optionalSeconds(input.fromSec);
    const toSec = optionalSeconds(input.toSec);
    if (fromSec === undefined || toSec === undefined || toSec >= fromSec) {
      throw new TypeError("playback rewind requires toSec before fromSec.");
    }
    return publishDomainActivityFact({
      definition: mediaActivityDefinition.facts.playbackRewound,
      domain: "media",
      sourceId: input.sourceId,
      resource: input.resource,
      occurredAt: input.occurredAt,
      id: input.id,
      payload: {
        fromSec,
        toSec,
        rewindSec: fromSec - toSec,
        targetBucketSec: Math.floor(toSec / 5) * 5,
        trigger: input.trigger,
        triggerDetail: input.triggerDetail?.trim() || undefined,
      },
    });
  },
} as const;
