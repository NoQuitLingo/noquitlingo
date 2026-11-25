import type {
  ActiveDownload,
  PodcastPlaybackErrorCategory,
} from "@lumoralingo/store";
import { message as describeMessage, type MessageKey } from "@lumoralingo/i18n";

export const PODCAST_PLAYBACK_SPEED_OPTIONS = [
  0.5, 0.75, 1, 1.25, 1.5, 1.75, 2,
] as const;

// Rates such as 1.25× can come from another player. Step to the next tenth,
// not a tenth past the off-grid rate; integer percent avoids floating-point drift.
export function getPodcastSpeedSteps(rate: number) {
  const percent = Number.isFinite(rate)
    ? Math.max(50, Math.min(200, Math.round(rate * 100)))
    : 100;
  return {
    current: percent / 100,
    slower: Math.max(5, Math.floor((percent - 1) / 10)) / 10,
    faster: Math.min(20, Math.ceil((percent + 1) / 10)) / 10,
  };
}

const PODCAST_REPLAY_END_EPSILON_MILLIS = 3000;

export type PodcastPlayerPrimaryAction = {
  key: "speed";
  value: number;
  enabled: boolean;
};

export type PodcastPlayerStatusLabel =
  "loading" | "playing" | "paused" | "error";

export type PodcastPlayerAdjustmentMode = "speed" | "caption-offset" | null;

const downloadStatusLabels = {
  pending: "podcast:player.download.queued",
  downloading: "podcast:player.download.downloading",
  paused: "podcast:feed.episodeState.downloadPaused",
  error: "podcast:feed.episodeState.downloadFailed",
} as const satisfies Record<ActiveDownload["status"], MessageKey>;

export function getPodcastDownloadActionPresentation({
  isDownloaded,
  status,
}: {
  isDownloaded: boolean;
  status?: ActiveDownload["status"];
}) {
  if (isDownloaded) {
    return {
      labelKey: "podcast:player.download.downloaded",
      accessibilityLabelKey: "podcast:player.download.removeA11y",
      selected: true,
      busy: false,
    } as const;
  }

  if (status) {
    const labelKey = downloadStatusLabels[status];
    return {
      labelKey,
      accessibilityLabelKey: labelKey,
      selected: false,
      busy: status === "pending" || status === "downloading",
    } as const;
  }

  return {
    labelKey: "podcast:player.download.add",
    accessibilityLabelKey: "podcast:player.download.addA11y",
    selected: false,
    busy: false,
  } as const;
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
