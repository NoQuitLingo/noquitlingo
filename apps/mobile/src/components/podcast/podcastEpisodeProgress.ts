interface PodcastEpisodeProgressInput {
  episode: {
    duration_seconds?: number | null;
    position_seconds?: number | null;
    progress_percent?: number | null;
    is_finished?: boolean | null;
    current_position?: number | null;
  };
  isCurrentEpisode: boolean;
  currentPositionSeconds?: number;
  currentDurationSeconds?: number;
}

interface PodcastEpisodeProgressResult {
  effectiveDuration: number;
  effectivePosition: number;
  progressPercent: number;
  isFinished: boolean;
}

const clampPercent = (value: number) => Math.min(100, Math.max(0, value));

const safePositiveNumber = (value: unknown, fallback: number) => {
  const numericValue = Number(value);
  return Number.isFinite(numericValue) && numericValue > 0
    ? numericValue
    : fallback;
};

const safeNonNegativeNumber = (value: unknown, fallback: number) => {
  const numericValue = Number(value);
  return Number.isFinite(numericValue) && numericValue >= 0
    ? numericValue
    : fallback;
};

export function resolvePodcastEpisodeProgress({
  episode,
  isCurrentEpisode,
  currentPositionSeconds,
  currentDurationSeconds,
}: PodcastEpisodeProgressInput): PodcastEpisodeProgressResult {
  const fallbackDuration = safePositiveNumber(episode.duration_seconds, 1);
  const liveDuration =
    isCurrentEpisode &&
    typeof currentDurationSeconds === "number" &&
    Number.isFinite(currentDurationSeconds) &&
    currentDurationSeconds > 0
      ? currentDurationSeconds
      : undefined;
  const effectiveDuration = liveDuration ?? fallbackDuration;
  const episodePosition = safeNonNegativeNumber(
    episode.position_seconds ?? episode.current_position,
    0,
  );
  const livePosition =
    isCurrentEpisode &&
    typeof currentPositionSeconds === "number" &&
    Number.isFinite(currentPositionSeconds) &&
    currentPositionSeconds >= 0
      ? currentPositionSeconds
      : undefined;
  const effectivePosition = livePosition ?? episodePosition;
  const progressPercent =
    !isCurrentEpisode && typeof episode.progress_percent === "number"
      ? clampPercent(episode.progress_percent)
      : clampPercent(
          Math.round((effectivePosition / Math.max(1, effectiveDuration)) * 1000) /
            10,
        );
  const isFinished =
    !!episode.is_finished ||
    (isCurrentEpisode &&
      effectiveDuration > 0 &&
      effectivePosition >= effectiveDuration - 3);

  return {
    effectiveDuration,
    effectivePosition,
    progressPercent,
    isFinished,
  };
}
