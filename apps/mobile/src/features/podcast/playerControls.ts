import type { PodcastPlaybackErrorCategory } from "@lumoralingo/store";
import { message as describeMessage } from "@lumoralingo/i18n";

export const PODCAST_PLAYBACK_SPEED_OPTIONS = [
  0.5, 0.75, 1, 1.25, 1.5, 1.75, 2,
] as const;

const PODCAST_REPLAY_END_EPSILON_MILLIS = 3000;

export type PodcastPlayerPrimaryAction = {
  key: "speed";
  value: number;
  enabled: boolean;
};

export type PodcastPlayerStatusLabel =
  "loading" | "playing" | "paused" | "error";

export type PodcastPlayerAdjustmentMode = "speed" | "caption-offset" | null;

export type PodcastDownloadActionPresentation = {
  state: "download" | "saving" | "downloaded";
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
      state: "downloaded",
      selected: true,
    };
  }

  if (isDownloading) {
    return {
      state: "saving",
      selected: false,
    };
  }

  return {
    state: "download",
    selected: false,
  };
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
    return "error";
  }

  if (isEpisodeLoading || isBuffering || (!hasPlaybackTiming && !isPlaying)) {
    return "loading";
  }

  return isPlaying ? "playing" : "paused";
}

export function getPodcastPlaybackErrorMessage(
  category: PodcastPlaybackErrorCategory,
) {
  return category === "insecure_audio_source"
    ? describeMessage("podcast:audioSecurity.message")
    : describeMessage(`podcast:player.playbackErrors.${category}`);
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
      value: playbackRate,
      enabled: true,
    },
  ];
}
