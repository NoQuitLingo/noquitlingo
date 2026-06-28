import type { LearningContextSurface, PlaybackContext } from "@lumoralingo/shared";

interface GlobalEpisodeInput {
  id: number | string;
  title?: string;
  duration_seconds?: number;
}

interface GlobalFeedInput {
  id?: number | string;
  title?: string;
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
  liveCaptions?: LiveCaptionInput;
  updatedAt?: string;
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

  return {
    id: "web:podcast-provider",
    platform: "web",
    kind: "global_media",
    title,
    priority: 5,
    updatedAt: input.updatedAt || new Date().toISOString(),
    resource: {
      type: "podcast_episode",
      id: episodeId,
      title,
      sourceId: input.currentFeed?.id ? String(input.currentFeed.id) : undefined,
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
      liveCaption: {
        partialText: input.liveCaptions?.partialText,
        recentText: recentText.slice(-5),
      },
    },
  };
}
