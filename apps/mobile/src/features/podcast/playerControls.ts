export const PODCAST_PLAYBACK_SPEED_OPTIONS = [
  0.5, 0.75, 1, 1.25, 1.5, 1.75, 2,
] as const;

export type PodcastPlayerPrimaryAction = {
  key: "speed";
  label: string;
  value: string;
  enabled: boolean;
};

export type PodcastPlayerStatusLabel = "LOADING" | "NOW PLAYING" | "PAUSED";

export type PodcastPlayerAdjustmentMode = "speed" | "caption-offset" | null;

export function getPodcastLiveCaptionButtonText(): "Live CC" {
  return "Live CC";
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
  isEpisodeLoading,
  isBuffering,
  hasPlaybackTiming,
  isPlaying,
}: {
  isEpisodeLoading: boolean;
  isBuffering: boolean;
  hasPlaybackTiming: boolean;
  isPlaying: boolean;
}): PodcastPlayerStatusLabel {
  if (isEpisodeLoading || isBuffering || (!hasPlaybackTiming && !isPlaying)) {
    return "LOADING";
  }

  return isPlaying ? "NOW PLAYING" : "PAUSED";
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
