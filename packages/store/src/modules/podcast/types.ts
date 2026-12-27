import type { PodcastEpisode } from "@noquitlingo/api";

export const PODCAST_PLAYBACK_ERROR_CATEGORIES = [
  "insecure_audio_source",
  "network_timeout",
  "network_unavailable",
  "http_status",
  "decoder",
  "source",
  "unknown",
] as const;

export type PodcastPlaybackErrorCategory =
  (typeof PODCAST_PLAYBACK_ERROR_CATEGORIES)[number];

const PODCAST_PLAYBACK_ERROR_CATEGORY_SET = new Set<string>(
  PODCAST_PLAYBACK_ERROR_CATEGORIES,
);

export function isPodcastPlaybackErrorCategory(
  value: unknown,
): value is PodcastPlaybackErrorCategory {
  return (
    typeof value === "string" && PODCAST_PLAYBACK_ERROR_CATEGORY_SET.has(value)
  );
}

export interface PodcastPlaybackError {
  category: PodcastPlaybackErrorCategory;
  recoverable: boolean;
  positionMillis: number;
  mediaId?: string;
  errorCodeName?: string;
}

export interface PodcastPlayerState {
  // State
  currentEpisode: PodcastEpisode | null;
  isPlaying: boolean;
  position: number; // millis
  duration: number; // millis
  isBuffering: boolean;
  playbackRate: number;
  playbackError: PodcastPlaybackError | null;

  // Actions
  setEpisode: (episode: PodcastEpisode) => void;
  setEpisodeProgress: (
    episode: PodcastEpisode,
    position: number,
    duration: number,
  ) => void;
  setIsPlaying: (isPlaying: boolean) => void;
  setProgress: (position: number, duration: number) => void;
  setBuffering: (isBuffering: boolean) => void;
  setPlaybackError: (error: PodcastPlaybackError | null) => void;
  setRate: (rate: number) => void;
  reset: () => void;
}
