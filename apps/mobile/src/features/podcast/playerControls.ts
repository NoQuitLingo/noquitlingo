import {
  PODCAST_PLAYBACK_ERROR_MESSAGES,
  type PodcastPlaybackErrorCategory,
} from "@lumoralingo/store";

export const PODCAST_PLAYBACK_SPEED_OPTIONS = [
  0.5, 0.75, 1, 1.25, 1.5, 1.75, 2,
] as const;

const PODCAST_REPLAY_END_EPSILON_MILLIS = 3000;

export type PodcastPlayerPrimaryAction = {
  key: "speed";
  label: string;
  value: string;
  enabled: boolean;
};

export type PodcastPlayerStatusLabel =
  | "LOADING"
  | "NOW PLAYING"
  | "PAUSED"
  | "PLAYBACK ERROR";

export type PodcastPlayerAdjustmentMode = "speed" | "caption-offset" | null;

export type PodcastDownloadActionPresentation = {
  accessibilityLabel: string;
  label: "Download" | "Saving" | "Downloaded";
  selected: boolean;
};

export function getPodcastDownloadActionPresentation({
  isDownloaded,
  isDownloading,
}: {
  isDownloaded: boolean;
  isDownloading: boolean;
}): PodcastDownloadActionPresentation {
  if (isDownloaded) {
    return {
      accessibilityLabel: "Remove downloaded podcast episode",
      label: "Downloaded",
      selected: true,
    };
  }

  if (isDownloading) {
    return {
      accessibilityLabel: "Podcast episode download in progress",
      label: "Saving",
      selected: false,
    };
  }

  return {
    accessibilityLabel: "Download podcast episode",
    label: "Download",
    selected: false,
  };
}

export function getPodcastLiveCaptionButtonText(): "Live CC" {
  return "Live CC";
}

export function getPodcastPlayerVisibleProgress({
  isCurrentEpisode,
  positionMillis,
  durationMillis,
  episodePositionMillis = 0,
  episodeDurationMillis = 0,
  episodeIsFinished = false,
}: {
  isCurrentEpisode: boolean;
  positionMillis: number;
  durationMillis: number;
  episodePositionMillis?: number;
  episodeDurationMillis?: number;
  episodeIsFinished?: boolean;
}) {
  const sourceDurationMillis = isCurrentEpisode
    ? durationMillis
    : episodeDurationMillis;
  const sourcePositionMillis = isCurrentEpisode
    ? positionMillis
    : episodePositionMillis;
  const safeDurationMillis = Number.isFinite(sourceDurationMillis)
    ? Math.max(0, sourceDurationMillis)
    : 0;
  const safePositionMillis = Number.isFinite(sourcePositionMillis)
    ? Math.max(0, sourcePositionMillis)
    : 0;
  const shouldReplayFromBeginning = Boolean(
    !isCurrentEpisode &&
    episodeIsFinished &&
    safeDurationMillis > 0 &&
    safePositionMillis >=
      safeDurationMillis - PODCAST_REPLAY_END_EPSILON_MILLIS,
  );

  return {
    positionMillis:
      safeDurationMillis > 0 && !shouldReplayFromBeginning
        ? Math.min(safePositionMillis, safeDurationMillis)
        : 0,
    durationMillis: safeDurationMillis,
  };
}

export function getPodcastSeekMillisFromTrackLocation({
  locationX,
  trackWidth,
  durationMillis,
}: {
  locationX: number;
  trackWidth: number;
  durationMillis: number;
}): number {
  const safeTrackWidth = Number.isFinite(trackWidth) ? trackWidth : 0;
  const safeDurationMillis = Number.isFinite(durationMillis)
    ? durationMillis
    : 0;

  if (safeTrackWidth <= 0 || safeDurationMillis <= 0) {
    return 0;
  }

  const safeLocationX = Number.isFinite(locationX) ? locationX : 0;
  const clampedLocationX = Math.max(0, Math.min(safeLocationX, safeTrackWidth));

  return Math.round((clampedLocationX / safeTrackWidth) * safeDurationMillis);
}

export function getPodcastPlayerStatusLabel({
  hasPlaybackError = false,
  isEpisodeLoading,
  isBuffering,
  hasPlaybackTiming,
  isPlaying,
}: {
  hasPlaybackError?: boolean;
  isEpisodeLoading: boolean;
  isBuffering: boolean;
  hasPlaybackTiming: boolean;
  isPlaying: boolean;
}): PodcastPlayerStatusLabel {
  if (hasPlaybackError) {
    return "PLAYBACK ERROR";
  }

  if (isEpisodeLoading || isBuffering || (!hasPlaybackTiming && !isPlaying)) {
    return "LOADING";
  }

  return isPlaying ? "NOW PLAYING" : "PAUSED";
}

export function getPodcastPlaybackErrorMessage(
  category: PodcastPlaybackErrorCategory,
): string {
  return PODCAST_PLAYBACK_ERROR_MESSAGES[category];
}

export function shouldCollapsePodcastAdjustmentOnPlayToggle({
  activeAdjustment,
  liveCaptionsOpen,
}: {
  activeAdjustment: PodcastPlayerAdjustmentMode;
  liveCaptionsOpen: boolean;
}): boolean {
  return !(activeAdjustment === "caption-offset" && liveCaptionsOpen);
}

export function shouldPausePodcastPlayerOnToggle({
  isCurrentEpisode,
  isBuffering,
  isPlaying,
}: {
  isCurrentEpisode: boolean;
  isBuffering: boolean;
  isPlaying: boolean;
}): boolean {
  return isCurrentEpisode && (isPlaying || isBuffering);
}

export function getPodcastPlayerPrimaryActions({
  playbackRate,
}: {
  playbackRate: number;
}): PodcastPlayerPrimaryAction[] {
  return [
    {
      key: "speed",
      label: "Speed",
      value: `${playbackRate}x`,
      enabled: true,
    },
  ];
}
