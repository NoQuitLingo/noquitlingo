import type { ActivityResourceRef, LiveCaptionActivityStatus } from "../types";
import { defineActivityDomain } from "./definition";
import { publishDomainActivityFact } from "./factFactory";

interface PodcastFactBase {
  sourceId: string;
  resource: ActivityResourceRef;
  occurredAt?: string;
  id?: string;
}

interface PodcastPlaybackFact extends PodcastFactBase {
  positionSec?: number;
  trigger?: "explicit" | "auto" | "native" | "recovery";
}

export const podcastActivityDefinition = defineActivityDomain({
  domain: "podcast",
  facts: {
    playbackStarted: {
      type: "podcast.playback_started.v1",
      projection: "recent_action",
      analytics: "specialized_pipeline",
      privacy: "identifier_only",
      test: "playing callback confirms playback start",
    },
    playbackPaused: {
      type: "podcast.playback_paused.v1",
      projection: "recent_action",
      analytics: "specialized_pipeline",
      privacy: "identifier_only",
      test: "pause callback confirms playback pause",
    },
    playbackCompleted: {
      type: "podcast.playback_completed.v1",
      projection: "recent_action",
      analytics: "evidence_owned",
      privacy: "identifier_only",
      test: "completion follows the authoritative completion boundary",
    },
    playbackRateChanged: {
      type: "podcast.playback_rate_changed.v1",
      projection: "recent_action",
      analytics: "emit",
      privacy: "identifier_only",
      test: "rate fact records the value applied to the audio authority",
    },
    liveCaptionsActivated: {
      type: "podcast.live_captions_activated.v1",
      projection: "recent_action",
      analytics: "emit",
      privacy: "identifier_only",
      test: "listening or synced state confirms caption activation",
    },
    liveCaptionsPaused: {
      type: "podcast.live_captions_paused.v1",
      projection: "recent_action",
      analytics: "emit",
      privacy: "identifier_only",
      test: "paused state follows an active caption session",
    },
    liveCaptionsDeactivated: {
      type: "podcast.live_captions_deactivated.v1",
      projection: "recent_action",
      analytics: "emit",
      privacy: "identifier_only",
      test: "idle source-less state confirms caption shutdown",
    },
    liveCaptionsFailed: {
      type: "podcast.live_captions_failed.v1",
      projection: "diagnostic",
      analytics: "none",
      privacy: "content_free",
      test: "provider error text is excluded from the fact",
    },
  },
} as const);

function seconds(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

function playbackFact(
  key: "playbackStarted" | "playbackPaused" | "playbackCompleted",
  input: PodcastPlaybackFact,
) {
  return publishDomainActivityFact({
    definition: podcastActivityDefinition.facts[key],
    domain: "podcast",
    sourceId: input.sourceId,
    resource: input.resource,
    occurredAt: input.occurredAt,
    id: input.id,
    payload: {
      positionSec: seconds(input.positionSec),
      trigger: input.trigger,
    },
  });
}

export const podcastActivity = {
  playbackStarted(input: PodcastPlaybackFact) {
    return playbackFact("playbackStarted", input);
  },
  playbackPaused(input: PodcastPlaybackFact) {
    return playbackFact("playbackPaused", input);
  },
  playbackCompleted(input: PodcastPlaybackFact) {
    return playbackFact("playbackCompleted", input);
  },
  playbackRateChanged(input: PodcastFactBase & { rate: number }) {
    if (!Number.isFinite(input.rate) || input.rate <= 0) {
      throw new TypeError("rate must be positive.");
    }
    return publishDomainActivityFact({
      definition: podcastActivityDefinition.facts.playbackRateChanged,
      domain: "podcast",
      sourceId: input.sourceId,
      resource: input.resource,
      occurredAt: input.occurredAt,
      id: input.id,
      payload: { rate: input.rate },
    });
  },
  liveCaptionsActivated(
    input: PodcastFactBase & {
      status: "listening" | "synced";
      source: "prepared" | "realtime";
    },
  ) {
    return publishDomainActivityFact({
      definition: podcastActivityDefinition.facts.liveCaptionsActivated,
      domain: "podcast",
      sourceId: input.sourceId,
      resource: input.resource,
      occurredAt: input.occurredAt,
      id: input.id,
      payload: { status: input.status, source: input.source },
    });
  },
  liveCaptionsPaused(
    input: PodcastFactBase & {
      source?: "prepared" | "realtime";
    },
  ) {
    return publishDomainActivityFact({
      definition: podcastActivityDefinition.facts.liveCaptionsPaused,
      domain: "podcast",
      sourceId: input.sourceId,
      resource: input.resource,
      occurredAt: input.occurredAt,
      id: input.id,
      payload: { source: input.source },
    });
  },
  liveCaptionsDeactivated(input: PodcastFactBase) {
    return publishDomainActivityFact({
      definition: podcastActivityDefinition.facts.liveCaptionsDeactivated,
      domain: "podcast",
      sourceId: input.sourceId,
      resource: input.resource,
      occurredAt: input.occurredAt,
      id: input.id,
      payload: {},
    });
  },
  liveCaptionsFailed(
    input: PodcastFactBase & { status?: LiveCaptionActivityStatus },
  ) {
    return publishDomainActivityFact({
      definition: podcastActivityDefinition.facts.liveCaptionsFailed,
      domain: "podcast",
      sourceId: input.sourceId,
      resource: input.resource,
      occurredAt: input.occurredAt,
      id: input.id,
      payload: { errorCode: "caption_runtime_failed", status: input.status },
    });
  },
} as const;
