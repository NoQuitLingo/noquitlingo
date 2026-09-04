import type {
  ActivityPlatform,
  ActivityResourceRef,
  LiveCaptionActivityStatus,
  PodcastBackgroundTaskStage,
} from "../types";
import { defineActivityDomain } from "./definition";
import { publishDomainActivityFact } from "./factFactory";
import {
  removePodcastBackgroundTask,
  upsertPodcastBackgroundTask,
} from "./podcastTaskStore";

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
      projection: "diagnostic",
      analytics: "none",
      privacy: "identifier_only",
      test: "playback-coupled pause is diagnostic, not a new caption action",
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
    favoriteAdded: {
      type: "podcast.favorite_added.v1",
      projection: "recent_action",
      analytics: "evidence_owned",
      privacy: "identifier_only",
      test: "favorite add follows the accepted server mutation",
    },
    favoriteRemoved: {
      type: "podcast.favorite_removed.v1",
      projection: "recent_action",
      analytics: "evidence_owned",
      privacy: "identifier_only",
      test: "favorite removal follows the accepted server mutation",
    },
    episodeAddedToPlaylist: {
      type: "podcast.episode_added_to_playlist.v1",
      projection: "recent_action",
      analytics: "evidence_owned",
      privacy: "identifier_only",
      test: "playlist membership add follows the returned playlist state",
    },
    episodeRemovedFromPlaylist: {
      type: "podcast.episode_removed_from_playlist.v1",
      projection: "recent_action",
      analytics: "evidence_owned",
      privacy: "identifier_only",
      test: "playlist membership removal follows the returned playlist state",
    },
    playlistCreated: {
      type: "podcast.playlist_created.v1",
      projection: "recent_action",
      analytics: "evidence_owned",
      privacy: "identifier_only",
      test: "playlist creation follows the returned persisted playlist",
    },
    playlistRenamed: {
      type: "podcast.playlist_renamed.v1",
      projection: "recent_action",
      analytics: "evidence_owned",
      privacy: "identifier_only",
      test: "playlist rename follows the returned persisted playlist",
    },
    playlistDeleted: {
      type: "podcast.playlist_deleted.v1",
      projection: "recent_action",
      analytics: "evidence_owned",
      privacy: "identifier_only",
      test: "playlist deletion follows the accepted server mutation",
    },
    playlistReordered: {
      type: "podcast.playlist_reordered.v1",
      projection: "recent_action",
      analytics: "evidence_owned",
      privacy: "identifier_only",
      test: "playlist reorder follows the accepted final playlist order",
    },
    feedSubscribed: {
      type: "podcast.feed_subscribed.v1",
      projection: "recent_action",
      analytics: "evidence_owned",
      privacy: "identifier_only",
      test: "subscription follows the returned persisted feed",
    },
    feedUnsubscribed: {
      type: "podcast.feed_unsubscribed.v1",
      projection: "recent_action",
      analytics: "evidence_owned",
      privacy: "identifier_only",
      test: "unsubscription follows the accepted server mutation",
    },
    subscriptionsImported: {
      type: "podcast.subscriptions_imported.v1",
      projection: "recent_action",
      analytics: "evidence_owned",
      privacy: "identifier_only",
      test: "OPML import records only accepted aggregate counts",
    },
    downloadStarted: {
      type: "podcast.download_started.v1",
      projection: "recent_action",
      analytics: "none",
      privacy: "identifier_only",
      test: "download starts after the scoped task is registered",
    },
    downloadCompleted: {
      type: "podcast.download_completed.v1",
      projection: "recent_action",
      analytics: "none",
      privacy: "identifier_only",
      test: "download completes only after durable offline registration",
    },
    downloadCancelled: {
      type: "podcast.download_cancelled.v1",
      projection: "recent_action",
      analytics: "none",
      privacy: "identifier_only",
      test: "download cancellation follows the aborted active attempt",
    },
    downloadFailed: {
      type: "podcast.download_failed.v1",
      projection: "recent_action",
      analytics: "none",
      privacy: "content_free",
      test: "download failure contains a bounded code and no provider error",
    },
    downloadRemoved: {
      type: "podcast.download_removed.v1",
      projection: "recent_action",
      analytics: "evidence_owned",
      privacy: "identifier_only",
      test: "offline removal follows successful storage deletion",
    },
    downloadsCleared: {
      type: "podcast.downloads_cleared.v1",
      projection: "recent_action",
      analytics: "evidence_owned",
      privacy: "identifier_only",
      test: "clear-all follows successful scoped storage deletion",
    },
    transcriptionStarted: {
      type: "podcast.transcription_started.v1",
      projection: "recent_action",
      analytics: "none",
      privacy: "identifier_only",
      test: "transcription starts after a job is accepted",
    },
    transcriptionCompleted: {
      type: "podcast.transcription_completed.v1",
      projection: "recent_action",
      analytics: "evidence_owned",
      privacy: "identifier_only",
      test: "transcription completes only after the result is persisted",
    },
    transcriptionFailed: {
      type: "podcast.transcription_failed.v1",
      projection: "recent_action",
      analytics: "none",
      privacy: "content_free",
      test: "transcription failure contains a bounded code and no provider text",
    },
  },
  capabilities: {
    playbackLifecycle: {
      projection: "ongoing_and_recent",
      authority: "confirmed Web Audio or native playback state",
      platforms: ["web", "mobile", "desktop"],
      factKeys: ["playbackStarted", "playbackPaused", "playbackCompleted"],
      coverage: "journey",
      test: "start, pause, completion, duplicate, and terminal ordering",
    },
    playbackRate: {
      projection: "ongoing_and_recent",
      authority: "playback rate applied by the media authority",
      platforms: ["web", "mobile", "desktop"],
      factKeys: ["playbackRateChanged"],
      coverage: "journey",
      test: "applied rate is retained in state and one recent action",
    },
    liveCaptions: {
      projection: "ongoing_and_recent",
      authority:
        "caption enabled lifecycle plus provider-neutral runtime status",
      platforms: ["web", "mobile", "desktop"],
      factKeys: [
        "liveCaptionsActivated",
        "liveCaptionsPaused",
        "liveCaptionsDeactivated",
        "liveCaptionsFailed",
      ],
      coverage: "journey",
      test: "connecting is state-only, playback pause is diagnostic, and enabled lifecycle transitions are exact",
    },
    favorites: {
      projection: "recent_action",
      authority: "accepted favorite API mutation",
      platforms: ["web", "mobile", "desktop"],
      factKeys: ["favoriteAdded", "favoriteRemoved"],
      coverage: "journey",
      test: "add and remove preserve the exact Episode target",
    },
    playlistMembership: {
      projection: "recent_action",
      authority: "playlist returned after accepted membership mutation",
      platforms: ["web", "mobile", "desktop"],
      factKeys: ["episodeAddedToPlaylist", "episodeRemovedFromPlaylist"],
      coverage: "journey",
      test: "Episode and destination Playlist identifiers survive serialization",
    },
    playlistManagement: {
      projection: "recent_action",
      authority: "accepted persisted Playlist response or deletion",
      platforms: ["web", "mobile", "desktop"],
      factKeys: [
        "playlistCreated",
        "playlistRenamed",
        "playlistDeleted",
        "playlistReordered",
      ],
      coverage: "journey",
      test: "create, rename, reorder, and delete use accepted final state",
    },
    subscriptions: {
      projection: "recent_action",
      authority: "accepted feed subscription mutation",
      platforms: ["web", "mobile", "desktop"],
      factKeys: ["feedSubscribed", "feedUnsubscribed"],
      coverage: "journey",
      test: "subscribe and unsubscribe retain the authoritative feed target",
    },
    bulkSubscriptionImport: {
      projection: "recent_action",
      authority: "accepted OPML import report",
      platforms: ["web", "mobile", "desktop"],
      factKeys: ["subscriptionsImported"],
      coverage: "contract",
      test: "import records bounded counts without filenames or feed content",
    },
    feedRefresh: {
      projection: "none",
      authority: "feed metadata refresh mutation",
      platforms: ["web", "mobile", "desktop"],
      factKeys: [],
      coverage: "none",
      test: "refresh support work does not manufacture a learner action",
      reason:
        "Refreshing remote feed metadata supports browsing and is not a distinct learning outcome.",
    },
    opmlExport: {
      projection: "none",
      authority: "generated OPML export",
      platforms: ["web", "mobile", "desktop"],
      factKeys: [],
      coverage: "none",
      test: "read-only export does not create Recent activity",
      reason:
        "Export is a portability read operation and does not mutate the learner domain.",
    },
    legacyPlaylistImport: {
      projection: "none",
      authority: "one-time legacy local playlist migration",
      platforms: ["web", "mobile", "desktop"],
      factKeys: [],
      coverage: "none",
      test: "automatic migration does not impersonate a user playlist action",
      reason:
        "Legacy playlist import is compatibility migration rather than an accepted current user operation.",
    },
    downloads: {
      projection: "ongoing_and_recent",
      authority: "scoped download manager and durable offline store",
      platforms: ["web", "mobile", "desktop"],
      factKeys: [
        "downloadStarted",
        "downloadCompleted",
        "downloadCancelled",
        "downloadFailed",
        "downloadRemoved",
        "downloadsCleared",
      ],
      coverage: "contract",
      test: "scoped task contract proves cross-route retention and every terminal outcome without external file I/O",
    },
    transcription: {
      projection: "ongoing_and_recent",
      authority: "accepted transcription job and persisted terminal result",
      platforms: ["web", "mobile", "desktop"],
      factKeys: [
        "transcriptionStarted",
        "transcriptionCompleted",
        "transcriptionFailed",
      ],
      coverage: "contract",
      test: "queued, processing, saving, completed, and failed lifecycle",
    },
    progressSync: {
      projection: "none",
      authority: "ordered listening-session and position-sync APIs",
      platforms: ["web", "mobile", "desktop"],
      factKeys: [],
      coverage: "none",
      test: "heartbeat and autosave do not flood recent activity",
      reason:
        "High-frequency persistence supports playback state and is not a separate user-visible activity.",
    },
  },
} as const);

function seconds(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

function nonEmpty(value: string | number, name: string): string {
  const result = String(value).trim();
  if (!result) throw new TypeError(`${name} must be non-empty.`);
  return result;
}

function boundedErrorCode(value: string | undefined, fallback: string): string {
  const normalized = value?.trim().toLowerCase();
  return normalized && /^[a-z][a-z0-9_.-]{0,79}$/.test(normalized)
    ? normalized
    : fallback;
}

type PodcastFactKey = keyof typeof podcastActivityDefinition.facts;

function podcastFact(
  key: PodcastFactKey,
  input: PodcastFactBase,
  payload: Record<string, unknown> = {},
) {
  return publishDomainActivityFact({
    definition: podcastActivityDefinition.facts[key],
    domain: "podcast",
    sourceId: input.sourceId,
    resource: input.resource,
    occurredAt: input.occurredAt,
    id: input.id,
    payload,
  });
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
  favoriteAdded(input: PodcastFactBase) {
    return podcastFact("favoriteAdded", input, { favorited: true });
  },
  favoriteRemoved(input: PodcastFactBase) {
    return podcastFact("favoriteRemoved", input, { favorited: false });
  },
  episodeAddedToPlaylist(
    input: PodcastFactBase & {
      playlistId: string | number;
      playlistName?: string;
      position?: number;
    },
  ) {
    return podcastFact("episodeAddedToPlaylist", input, {
      playlistId: nonEmpty(input.playlistId, "playlistId"),
      playlistName: input.playlistName?.trim() || undefined,
      position:
        typeof input.position === "number" && input.position >= 0
          ? Math.floor(input.position)
          : undefined,
      outcome: "added",
    });
  },
  episodeRemovedFromPlaylist(
    input: PodcastFactBase & {
      playlistId: string | number;
      playlistName?: string;
    },
  ) {
    return podcastFact("episodeRemovedFromPlaylist", input, {
      playlistId: nonEmpty(input.playlistId, "playlistId"),
      playlistName: input.playlistName?.trim() || undefined,
      outcome: "removed",
    });
  },
  playlistCreated(input: PodcastFactBase & { episodeCount?: number }) {
    return podcastFact("playlistCreated", input, {
      outcome: "created",
      episodeCount:
        typeof input.episodeCount === "number" && input.episodeCount >= 0
          ? Math.floor(input.episodeCount)
          : undefined,
    });
  },
  playlistRenamed(
    input: PodcastFactBase & { previousName?: string; name: string },
  ) {
    return podcastFact("playlistRenamed", input, {
      previousName: input.previousName?.trim() || undefined,
      name: nonEmpty(input.name, "name"),
      outcome: "renamed",
    });
  },
  playlistDeleted(input: PodcastFactBase) {
    return podcastFact("playlistDeleted", input, { outcome: "deleted" });
  },
  playlistReordered(
    input: PodcastFactBase & {
      episodeId: string | number;
      fromIndex: number;
      toIndex: number;
    },
  ) {
    if (
      !Number.isInteger(input.fromIndex) ||
      !Number.isInteger(input.toIndex) ||
      input.fromIndex < 0 ||
      input.toIndex < 0
    ) {
      throw new TypeError("playlist indexes must be non-negative integers.");
    }
    return podcastFact("playlistReordered", input, {
      episodeId: nonEmpty(input.episodeId, "episodeId"),
      fromIndex: input.fromIndex,
      toIndex: input.toIndex,
      outcome: "reordered",
    });
  },
  feedSubscribed(input: PodcastFactBase) {
    return podcastFact("feedSubscribed", input, { subscribed: true });
  },
  feedUnsubscribed(input: PodcastFactBase) {
    return podcastFact("feedUnsubscribed", input, { subscribed: false });
  },
  subscriptionsImported(
    input: PodcastFactBase & {
      imported: number;
      skipped?: number;
      failed?: number;
      total?: number;
    },
  ) {
    const count = (value: number | undefined) =>
      typeof value === "number" && Number.isFinite(value) && value >= 0
        ? Math.floor(value)
        : undefined;
    return podcastFact("subscriptionsImported", input, {
      imported: count(input.imported) ?? 0,
      skipped: count(input.skipped),
      failed: count(input.failed),
      total: count(input.total),
      outcome: "imported",
    });
  },
  downloadRemoved(input: PodcastFactBase) {
    return podcastFact("downloadRemoved", input, { outcome: "removed" });
  },
  downloadsCleared(input: PodcastFactBase & { removedCount?: number }) {
    return podcastFact("downloadsCleared", input, {
      removedCount:
        typeof input.removedCount === "number" && input.removedCount >= 0
          ? Math.floor(input.removedCount)
          : undefined,
      outcome: "cleared",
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

interface PodcastTaskReference {
  taskId: string;
  platform: ActivityPlatform;
  sourceId: string;
  resource: ActivityResourceRef;
  occurredAt?: string;
}

interface PodcastTaskStartInput extends PodcastTaskReference {
  operation?: "download" | "transcribe" | "retranscribe";
  stage?: PodcastBackgroundTaskStage;
  progress?: number;
}

function taskFactInput(
  input: PodcastTaskReference,
  suffix: string,
): PodcastFactBase {
  return {
    sourceId: input.sourceId,
    resource: input.resource,
    occurredAt: input.occurredAt,
    id: `${nonEmpty(input.taskId, "taskId")}:${suffix}`,
  };
}

function updateTask(
  kind: "download" | "transcription",
  input: PodcastTaskStartInput,
  stage: PodcastBackgroundTaskStage,
) {
  return upsertPodcastBackgroundTask({
    id: nonEmpty(input.taskId, "taskId"),
    kind,
    platform: input.platform,
    sourceId: input.sourceId,
    resource: input.resource,
    stage,
    progress: input.progress,
    operation: input.operation,
    updatedAt: input.occurredAt,
  });
}

export const podcastTaskActivity = {
  downloadStarted(input: PodcastTaskStartInput) {
    updateTask("download", input, input.stage ?? "downloading");
    return podcastFact("downloadStarted", taskFactInput(input, "started"), {
      taskId: input.taskId,
      stage: input.stage ?? "downloading",
      outcome: "started",
    });
  },
  downloadProgress(
    input: PodcastTaskReference & {
      progress: number;
      stage?: "queued" | "downloading" | "paused";
    },
  ) {
    return updateTask("download", input, input.stage ?? "downloading");
  },
  downloadCompleted(input: PodcastTaskReference) {
    removePodcastBackgroundTask(input.taskId);
    return podcastFact("downloadCompleted", taskFactInput(input, "completed"), {
      taskId: input.taskId,
      outcome: "completed",
    });
  },
  downloadCancelled(input: PodcastTaskReference) {
    removePodcastBackgroundTask(input.taskId);
    return podcastFact("downloadCancelled", taskFactInput(input, "cancelled"), {
      taskId: input.taskId,
      outcome: "cancelled",
    });
  },
  downloadFailed(input: PodcastTaskReference & { errorCode?: string }) {
    removePodcastBackgroundTask(input.taskId);
    return podcastFact("downloadFailed", taskFactInput(input, "failed"), {
      taskId: input.taskId,
      outcome: "failed",
      errorCode: boundedErrorCode(input.errorCode, "download_failed"),
    });
  },
  transcriptionStarted(
    input: PodcastTaskStartInput & {
      executor?: "server" | "desktop_local" | "mobile_upload";
    },
  ) {
    updateTask("transcription", input, input.stage ?? "queued");
    return podcastFact(
      "transcriptionStarted",
      taskFactInput(input, "started"),
      {
        taskId: input.taskId,
        operation: input.operation ?? "transcribe",
        executor: input.executor,
        stage: input.stage ?? "queued",
        outcome: "started",
      },
    );
  },
  transcriptionStage(
    input: PodcastTaskReference & {
      stage: "queued" | "downloading" | "transcribing" | "saving";
      operation?: "transcribe" | "retranscribe";
    },
  ) {
    return updateTask("transcription", input, input.stage);
  },
  transcriptionCompleted(input: PodcastTaskReference) {
    removePodcastBackgroundTask(input.taskId);
    return podcastFact(
      "transcriptionCompleted",
      taskFactInput(input, "completed"),
      { taskId: input.taskId, outcome: "completed" },
    );
  },
  transcriptionFailed(input: PodcastTaskReference & { errorCode?: string }) {
    removePodcastBackgroundTask(input.taskId);
    return podcastFact("transcriptionFailed", taskFactInput(input, "failed"), {
      taskId: input.taskId,
      outcome: "failed",
      errorCode: boundedErrorCode(input.errorCode, "transcription_failed"),
    });
  },
} as const;
