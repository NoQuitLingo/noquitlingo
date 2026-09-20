import {
  buildFocusedSentenceActivityState,
  buildMediaActivityState,
  buildReadingActivityState,
  buildVisualTextRegionActivityState,
  type BuildFocusedSentenceActivityStateInput,
  type BuildMediaActivityStateInput,
  type BuildReadingActivityStateInput,
  type BuildVisualTextRegionActivityStateInput,
} from "./builders";
import type {
  ActivityContributionV1,
  ActivityPlatform,
  ActivityResourceRef,
  ActivitySceneKind,
  LiveCaptionActivityStatus,
  PlaybackActivityState,
  PodcastBackgroundTaskActivity,
  PodcastPlaybackActivityState,
  SemanticBackgroundTaskActivity,
} from "./types";
import type { AudiobookBackgroundTaskActivity } from "./domains/audiobookTaskStore";

interface BaseContributionInput {
  id: string;
  platform: ActivityPlatform;
  title?: string;
  priority?: number;
  resource: ActivityResourceRef;
  updatedAt?: string;
}

function baseContribution(
  input: BaseContributionInput,
  domain: string,
  activity: string,
): Omit<ActivityContributionV1, "state"> {
  return {
    id: input.id,
    platform: input.platform,
    domain,
    activity,
    title: input.title,
    priority: input.priority ?? 40,
    updatedAt: input.updatedAt || new Date().toISOString(),
    resource: input.resource,
  };
}

export interface CreateReadingActivityContributionInput
  extends BaseContributionInput, BuildReadingActivityStateInput {}

export function createReadingActivityContribution(
  input: CreateReadingActivityContributionInput,
): ActivityContributionV1 | null {
  if (!input.id.trim() || !input.resource.id) return null;
  return {
    ...baseContribution(input, "reading", "reading"),
    state: buildReadingActivityState(input),
  };
}

export interface CreateMediaActivityContributionInput
  extends BaseContributionInput, BuildMediaActivityStateInput {}

export function createMediaActivityContribution(
  input: CreateMediaActivityContributionInput,
): ActivityContributionV1 | null {
  if (!input.id.trim() || !input.resource.id) return null;
  const isPlaying = Boolean(input.playback.isPlaying);
  return {
    ...baseContribution(
      input,
      input.sourceType || "media",
      isPlaying ? "listening" : "studying_media",
    ),
    state: buildMediaActivityState(input),
  };
}

export interface CreateFocusedSentenceActivityContributionInput
  extends BaseContributionInput, BuildFocusedSentenceActivityStateInput {}

export function createFocusedSentenceActivityContribution(
  input: CreateFocusedSentenceActivityContributionInput,
): ActivityContributionV1 | null {
  if (!input.id.trim() || !input.resource.id) return null;
  return {
    ...baseContribution(
      input,
      input.kind,
      input.kind === "review" ? "reviewing" : "studying_sentence",
    ),
    state: buildFocusedSentenceActivityState(input),
  };
}

export interface CreateVisualTextRegionActivityContributionInput
  extends BaseContributionInput, BuildVisualTextRegionActivityStateInput {}

export function createVisualTextRegionActivityContribution(
  input: CreateVisualTextRegionActivityContributionInput,
): ActivityContributionV1 | null {
  if (!input.id.trim() || !input.resource.id) return null;
  return {
    ...baseContribution(input, input.kind, "reading_visual_content"),
    state: buildVisualTextRegionActivityState(input),
  };
}

export interface PodcastEpisodeActivityInput {
  id: number | string;
  title?: string;
  duration_seconds?: number;
}

export interface PodcastFeedActivityInput {
  id?: number | string;
  title?: string;
}

export interface PodcastQueueItemActivityInput {
  episode: PodcastEpisodeActivityInput;
  feed: PodcastFeedActivityInput;
}

export interface PodcastPlaybackSourceActivityInput {
  mode: "single" | "channel" | "playlist" | string;
  sourceName?: string;
  feedId?: number | string;
  feedTitle?: string;
  playlistId?: number | string;
  playlistName?: string;
  entryPoint?: string;
  orderMode?: "ordered" | "shuffle";
  sourceOrder?: { progress_filter?: string; query?: string };
}

export interface PodcastLiveCaptionActivityInput {
  enabled: boolean;
  status: LiveCaptionActivityStatus;
  source?: "prepared" | "realtime";
  partialText?: string;
  recentSegments?: string[];
  recentText?: string[];
}

export interface CreatePodcastPlaybackActivityContributionInput {
  id: string;
  platform: ActivityPlatform;
  currentEpisode?: PodcastEpisodeActivityInput | null;
  currentFeed?: PodcastFeedActivityInput | null;
  playback: PlaybackActivityState;
  playbackSource?: PodcastPlaybackSourceActivityInput;
  queue?: PodcastQueueItemActivityInput[] | null;
  queueIndex?: number;
  liveCaptions?: PodcastLiveCaptionActivityInput;
  title?: string;
  priority?: number;
  updatedAt?: string;
}

const PODCAST_QUEUE_LIMIT = 8;

function buildPodcastQueue(
  episode: PodcastEpisodeActivityInput,
  feed: PodcastFeedActivityInput | null | undefined,
  queue: PodcastQueueItemActivityInput[] | null | undefined,
  queueIndex: number | undefined,
  mode: string,
): NonNullable<PodcastPlaybackActivityState["queue"]> {
  const complete = Boolean(queue?.length);
  const effective = complete ? queue! : [{ episode, feed: feed ?? {} }];
  const resolved =
    typeof queueIndex === "number" &&
    Number.isFinite(queueIndex) &&
    queueIndex >= 0 &&
    queueIndex < effective.length
      ? Math.floor(queueIndex)
      : Math.max(
          0,
          effective.findIndex(
            (item) => String(item.episode.id) === String(episode.id),
          ),
        );
  const start = Math.min(
    Math.max(0, effective.length - PODCAST_QUEUE_LIMIT),
    Math.max(0, resolved - Math.floor(PODCAST_QUEUE_LIMIT / 2)),
  );
  return {
    currentIndex: complete || mode === "single" ? resolved : undefined,
    itemCount: complete || mode === "single" ? effective.length : undefined,
    complete: complete || mode === "single",
    items: effective
      .slice(start, start + PODCAST_QUEUE_LIMIT)
      .map((item, offset) => ({
        index: start + offset,
        episodeId: String(item.episode.id),
        title: item.episode.title,
        feedId: item.feed.id === undefined ? undefined : String(item.feed.id),
        feedTitle: item.feed.title,
      })),
  };
}

export function createPodcastPlaybackActivityContribution(
  input: CreatePodcastPlaybackActivityContributionInput,
): ActivityContributionV1 | null {
  const episode = input.currentEpisode;
  if (!episode?.id || !input.id.trim()) return null;
  const episodeId = String(episode.id);
  const title = input.title || episode.title || "Podcast episode";
  const playbackSource = input.playbackSource ?? { mode: "single" as const };
  const sourceId =
    playbackSource.mode === "playlist"
      ? playbackSource.playlistId
      : playbackSource.mode === "channel"
        ? playbackSource.feedId
        : undefined;
  const sourceTitle =
    playbackSource.sourceName ||
    (playbackSource.mode === "playlist"
      ? playbackSource.playlistName
      : playbackSource.mode === "channel"
        ? playbackSource.feedTitle
        : undefined);
  const recentText =
    input.liveCaptions?.recentText || input.liveCaptions?.recentSegments || [];
  return {
    id: input.id,
    platform: input.platform,
    domain: "podcast",
    activity: "listening",
    title,
    priority: input.priority ?? 5,
    updatedAt: input.updatedAt || new Date().toISOString(),
    resource: {
      type: "podcast_episode",
      id: episodeId,
      title,
      sourceId:
        input.currentFeed?.id === undefined
          ? undefined
          : String(input.currentFeed.id),
      sourceTitle: input.currentFeed?.title,
    },
    state: {
      type: "podcast_playback",
      playback: {
        isPlaying: Boolean(input.playback.isPlaying),
        positionSec: input.playback.positionSec,
        durationSec: input.playback.durationSec,
        playbackRate: input.playback.playbackRate,
      },
      currentEpisode: {
        id: episodeId,
        title,
        feedTitle: input.currentFeed?.title,
      },
      playbackSource: {
        mode: playbackSource.mode,
        id: sourceId === undefined ? undefined : String(sourceId),
        title: sourceTitle,
        entryPoint: playbackSource.entryPoint,
        orderMode: playbackSource.orderMode ?? "ordered",
        filter: playbackSource.sourceOrder
          ? {
              progress: playbackSource.sourceOrder.progress_filter,
              query: playbackSource.sourceOrder.query,
            }
          : undefined,
      },
      queue: buildPodcastQueue(
        episode,
        input.currentFeed,
        input.queue,
        input.queueIndex,
        playbackSource.mode,
      ),
      liveCaptions: input.liveCaptions
        ? {
            enabled: input.liveCaptions.enabled,
            status: input.liveCaptions.status,
            source: input.liveCaptions.source,
            partialText: input.liveCaptions.partialText,
            recentText: recentText.slice(-5),
          }
        : undefined,
    },
  };
}

const PODCAST_TASK_LIMIT = 8;

export function createPodcastTasksActivityContribution(input: {
  id: string;
  platform: ActivityPlatform;
  tasks: readonly PodcastBackgroundTaskActivity[];
  updatedAt?: string;
}): ActivityContributionV1 | null {
  const tasks = input.tasks
    .filter((task) => task.platform === input.platform)
    .slice(0, PODCAST_TASK_LIMIT);
  if (!input.id.trim() || tasks.length === 0) return null;
  const current = tasks[0]!;
  return {
    id: input.id,
    platform: input.platform,
    domain: "podcast",
    activity: "background_tasks",
    priority: 10,
    updatedAt: input.updatedAt || current.updatedAt,
    resource: current.resource,
    state: {
      type: "podcast_tasks",
      tasks: tasks.map((task) => ({
        ...task,
        progress:
          typeof task.progress === "number" && Number.isFinite(task.progress)
            ? Math.max(0, Math.min(1, task.progress))
            : undefined,
      })),
    },
  };
}

export function createAudiobookTasksActivityContribution(input: {
  id: string;
  ownerScope: string;
  platform: ActivityPlatform;
  tasks: readonly AudiobookBackgroundTaskActivity[];
  updatedAt?: string;
}): ActivityContributionV1 | null {
  const tasks = input.tasks
    .filter(
      (task) =>
        task.platform === input.platform &&
        task.ownerScope === input.ownerScope,
    )
    .slice(0, PODCAST_TASK_LIMIT);
  if (!input.id.trim() || !input.ownerScope.trim() || tasks.length === 0) {
    return null;
  }
  const current = tasks[0]!;
  return {
    id: input.id,
    platform: input.platform,
    domain: "audiobook",
    activity: "background_tasks",
    priority: 10,
    updatedAt: input.updatedAt || current.updatedAt,
    resource: current.resource,
    state: {
      type: "generic",
      kind: "audiobook_background_tasks",
      data: {
        tasks: tasks.map(({ ownerScope: _ownerScope, ...task }) => ({
          ...task,
          progress:
            typeof task.progress === "number" && Number.isFinite(task.progress)
              ? Math.max(0, Math.min(1, task.progress))
              : undefined,
        })),
      },
    },
  };
}

export function createSemanticTasksActivityContribution(input: {
  id: string;
  platform: ActivityPlatform;
  domain: SemanticBackgroundTaskActivity["domain"];
  tasks: readonly SemanticBackgroundTaskActivity[];
  updatedAt?: string;
}): ActivityContributionV1 | null {
  const tasks = input.tasks
    .filter(
      (task) =>
        task.platform === input.platform && task.domain === input.domain,
    )
    .slice(0, PODCAST_TASK_LIMIT);
  if (!input.id.trim() || tasks.length === 0) return null;
  const current = tasks[0]!;
  return {
    id: input.id,
    platform: input.platform,
    domain: input.domain,
    activity: "background_tasks",
    priority: 10,
    updatedAt: input.updatedAt || current.updatedAt,
    resource: current.resource,
    state: {
      type: "generic",
      kind: "background_tasks",
      data: {
        tasks: tasks.map((task) => ({
          ...task,
          progress:
            typeof task.progress === "number" && Number.isFinite(task.progress)
              ? Math.max(0, Math.min(1, task.progress))
              : undefined,
        })),
      },
    },
  };
}

export function getActivityResourceTypeForScene(
  kind: ActivitySceneKind,
): ActivityResourceRef["type"] {
  if (kind === "reading" || kind === "sentence_study") return "article";
  if (kind === "podcast") return "podcast_episode";
  if (kind === "audiobook") return "audiobook_chapter";
  if (kind === "review") return "review_set";
  return kind;
}
