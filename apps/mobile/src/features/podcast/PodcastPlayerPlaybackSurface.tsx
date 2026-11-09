import { memo } from "react";
import { Text, View } from "react-native";
import { formatDuration } from "@lumoralingo/shared";
import { usePodcastStore } from "@lumoralingo/store";
import { useI18n } from "@lumoralingo/i18n/react";

import { PodcastPlayButtonSurface } from "./PodcastPlayButtonSurface";
import {
  getPodcastPlayerStatusLabel,
  getPodcastPlayerVisibleProgress,
  shouldPausePodcastPlayerOnToggle,
} from "./playerControls";
import { PodcastSeekBar } from "./PodcastSeekBar";

export interface PodcastPlayerProgressFallback {
  episodeId: number;
  episodePositionMillis: number;
  episodeDurationMillis: number;
  episodeIsFinished: boolean;
}

export type PodcastPlayerToggleIntent = "pause" | "resume";

export function getPodcastPlayerVisibleProgressSnapshot({
  episodeId,
  episodePositionMillis,
  episodeDurationMillis,
  episodeIsFinished,
}: PodcastPlayerProgressFallback) {
  const state = usePodcastStore.getState();

  return getPodcastPlayerVisibleProgress({
    isCurrentEpisode: state.currentEpisode?.id === episodeId,
    positionMillis: state.position,
    durationMillis: state.duration,
    episodePositionMillis,
    episodeDurationMillis,
    episodeIsFinished,
  });
}

export const PodcastPlayerStatus = memo(function PodcastPlayerStatus({
  episodeId,
  episodeDurationMillis,
  isEpisodeLoading,
}: Pick<
  PodcastPlayerProgressFallback,
  "episodeId" | "episodeDurationMillis"
> & {
  isEpisodeLoading: boolean;
}) {
  const { t } = useI18n();
  const currentEpisodeId = usePodcastStore(
    (state) => state.currentEpisode?.id ?? null,
  );
  const durationMillis = usePodcastStore((state) => state.duration);
  const isPlaying = usePodcastStore((state) => state.isPlaying);
  const isBuffering = usePodcastStore((state) => state.isBuffering);
  const playbackError = usePodcastStore((state) => state.playbackError);
  const isCurrentEpisode = currentEpisodeId === episodeId;
  const playerStatusLabel = getPodcastPlayerStatusLabel({
    hasPlaybackError: isCurrentEpisode && Boolean(playbackError),
    isEpisodeLoading,
    isBuffering: isCurrentEpisode && isBuffering,
    hasPlaybackTiming:
      (isCurrentEpisode ? durationMillis : episodeDurationMillis) > 1,
    isPlaying: isCurrentEpisode && isPlaying,
  });

  if (playerStatusLabel === "playing" || playerStatusLabel === "paused") {
    return null;
  }

  return (
    <Text
      accessibilityLiveRegion="polite"
      className="text-text-muted text-xs font-bold tracking-widest"
    >
      {t(`podcast:player.status.${playerStatusLabel}`)}
    </Text>
  );
});

export const PodcastPlayerProgress = memo(function PodcastPlayerProgress({
  episodeId,
  episodePositionMillis,
  episodeDurationMillis,
  episodeIsFinished,
  onSeek,
}: PodcastPlayerProgressFallback & {
  onSeek: (millis: number) => void | Promise<void>;
}) {
  const currentEpisodeId = usePodcastStore(
    (state) => state.currentEpisode?.id ?? null,
  );
  const positionMillis = usePodcastStore((state) => state.position);
  const durationMillis = usePodcastStore((state) => state.duration);
  const isBuffering = usePodcastStore((state) => state.isBuffering);
  const isCurrentEpisode = currentEpisodeId === episodeId;
  const visiblePlaybackProgress = getPodcastPlayerVisibleProgress({
    isCurrentEpisode,
    positionMillis,
    durationMillis,
    episodePositionMillis,
    episodeDurationMillis,
    episodeIsFinished,
  });

  return (
    <View className="w-full mb-8">
      <PodcastSeekBar
        positionMillis={visiblePlaybackProgress.positionMillis}
        durationMillis={visiblePlaybackProgress.durationMillis}
        isBuffering={isCurrentEpisode && isBuffering}
        onSeek={onSeek}
      />
      <View className="flex-row justify-between">
        <Text className="text-text-muted text-xs font-mono">
          {formatDuration(visiblePlaybackProgress.positionMillis / 60000)}
        </Text>
        <Text className="text-text-muted text-xs font-mono">
          {formatDuration(
            (visiblePlaybackProgress.durationMillis -
              visiblePlaybackProgress.positionMillis) /
              60000,
          )}
        </Text>
      </View>
    </View>
  );
});

export const PodcastPlayerPlayButton = memo(function PodcastPlayerPlayButton({
  episodeId,
  isInitializing = false,
  onToggle,
  onRetry,
}: {
  episodeId: number;
  isInitializing?: boolean;
  onToggle: (intent: PodcastPlayerToggleIntent) => void;
  onRetry?: () => void;
}) {
  const { t } = useI18n();
  const currentEpisodeId = usePodcastStore(
    (state) => state.currentEpisode?.id ?? null,
  );
  const isPlaying = usePodcastStore((state) => state.isPlaying);
  const isBuffering = usePodcastStore((state) => state.isBuffering);
  const playbackError = usePodcastStore((state) => state.playbackError);
  const isCurrentEpisode = currentEpisodeId === episodeId;
  const activePlaybackError = isCurrentEpisode ? playbackError : null;

  const togglePlay = () => {
    if (isInitializing) return;
    if (onRetry) {
      onRetry();
      return;
    }
    if (activePlaybackError && !activePlaybackError.recoverable) {
      return;
    }

    onToggle(
      shouldPausePodcastPlayerOnToggle({
        isCurrentEpisode,
        isBuffering,
        isPlaying,
      })
        ? "pause"
        : "resume",
    );
  };

  return (
    <PodcastPlayButtonSurface
      onPress={togglePlay}
      isPlaying={!onRetry && isCurrentEpisode && isPlaying}
      isBuffering={
        isInitializing || (!onRetry && isCurrentEpisode && isBuffering)
      }
      disabled={Boolean(
        isInitializing ||
        (!onRetry && activePlaybackError && !activePlaybackError.recoverable),
      )}
      label={
        isInitializing
          ? t("podcast:player.status.loading")
          : onRetry || activePlaybackError?.recoverable
            ? t("podcast:player.retryPlayback")
            : activePlaybackError
              ? t("podcast:player.unavailable")
              : isCurrentEpisode && (isPlaying || isBuffering)
                ? t("podcast:player.pause")
                : t("podcast:player.resume")
      }
    />
  );
});
