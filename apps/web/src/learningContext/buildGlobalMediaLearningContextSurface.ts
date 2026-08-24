import type {
  LearningContextSurface,
  PlaybackContext,
} from "@lumoralingo/shared";
import { getLearningContextPlatform } from "./platform";

interface GlobalEpisodeInput {
  id: number | string;
  title?: string;
  duration_seconds?: number;
}

interface GlobalFeedInput {
  id?: number | string;
  title?: string;
}

interface GlobalQueueItemInput {
  episode: GlobalEpisodeInput;
  feed: GlobalFeedInput;
}

interface GlobalPlaybackSourceInput {
  mode: "single" | "channel" | "playlist";
  sourceName?: string;
  feedId?: number | string;
  feedTitle?: string;
  playlistId?: number | string;
  playlistName?: string;
  entryPoint?: string;
  orderMode?: "ordered" | "shuffle";
  sourceOrder?: {
    progress_filter?: string;
    query?: string;
  };
}

interface LiveCaptionInput {
  partialText?: string;
  recentSegments?: string[];
  recentText?: string[];
}

export interface BuildGlobalMediaLearningContextSurfaceInput {
  currentEpisode?: GlobalEpisodeInput | null;
  currentFeed?: GlobalFeedInput | null;
  playback: PlaybackContext;
  playbackSource?: GlobalPlaybackSourceInput;
  queue?: GlobalQueueItemInput[] | null;
  queueIndex?: number;
  liveCaptions?: LiveCaptionInput;
  updatedAt?: string;
}

const GLOBAL_MEDIA_QUEUE_ITEM_LIMIT = 8;

function buildQueueContext(
  episode: GlobalEpisodeInput,
  feed: GlobalFeedInput | null | undefined,
  queue: GlobalQueueItemInput[] | null | undefined,
  queueIndex: number | undefined,
  sourceMode: GlobalPlaybackSourceInput["mode"],
) {
  const hasKnownQueue = Boolean(queue && queue.length > 0);
  const effectiveQueue = hasKnownQueue
    ? queue!
    : [{ episode, feed: feed ?? { title: undefined } }];
  const resolvedIndex =
    typeof queueIndex === "number" &&
    Number.isFinite(queueIndex) &&
    queueIndex >= 0 &&
    queueIndex < effectiveQueue.length
      ? Math.floor(queueIndex)
      : Math.max(
          0,
          effectiveQueue.findIndex(
            (item) => String(item.episode.id) === String(episode.id),
          ),
        );
  const maxStart = Math.max(
    0,
    effectiveQueue.length - GLOBAL_MEDIA_QUEUE_ITEM_LIMIT,
  );
  const start = Math.min(
    maxStart,
    Math.max(0, resolvedIndex - Math.floor(GLOBAL_MEDIA_QUEUE_ITEM_LIMIT / 2)),
  );

  return {
    currentIndex:
      hasKnownQueue || sourceMode === "single" ? resolvedIndex : undefined,
    itemCount:
      hasKnownQueue || sourceMode === "single"
        ? effectiveQueue.length
        : undefined,
    complete: hasKnownQueue || sourceMode === "single",
    items: effectiveQueue
      .slice(start, start + GLOBAL_MEDIA_QUEUE_ITEM_LIMIT)
      .map((item, offset) => ({
        index: start + offset,
        episodeId: String(item.episode.id),
        title: item.episode.title,
        feedId: item.feed.id === undefined ? undefined : String(item.feed.id),
        feedTitle: item.feed.title,
      })),
  };
}

export function buildGlobalMediaLearningContextSurface(
  input: BuildGlobalMediaLearningContextSurfaceInput,
): LearningContextSurface | null {
  const episode = input.currentEpisode;
  if (!episode?.id) return null;

  const episodeId = String(episode.id);
  const title = episode.title || "Podcast episode";
  const recentText =
    input.liveCaptions?.recentText || input.liveCaptions?.recentSegments || [];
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

  return {
    id: "web:podcast-provider",
    platform: getLearningContextPlatform(),
    kind: "global_media",
    title,
    priority: 5,
    updatedAt: input.updatedAt || new Date().toISOString(),
    resource: {
      type: "podcast_episode",
      id: episodeId,
      title,
      sourceId: input.currentFeed?.id
        ? String(input.currentFeed.id)
        : undefined,
      sourceTitle: input.currentFeed?.title,
    },
    focus: {
      type: "global_media",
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
      queue: buildQueueContext(
        episode,
        input.currentFeed,
        input.queue,
        input.queueIndex,
        playbackSource.mode,
      ),
      liveCaption: {
        partialText: input.liveCaptions?.partialText,
        recentText: recentText.slice(-5),
      },
    },
  };
}
