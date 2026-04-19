interface PodcastReviewItemLike {
  content_scope_id?: string | null;
  metadata?: Record<string, unknown> | null;
}

interface PodcastReviewSignalTimingLike {
  start_time_seconds?: number | null;
  end_time_seconds?: number | null;
}

export const PODCAST_REVIEW_LOOP_TAIL_SECONDS = 2;

function parsePositiveInteger(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isInteger(value) && value > 0 ? value : null;
  }

  if (typeof value !== "string") {
    return null;
  }

  const normalized = value.trim();
  if (!normalized) {
    return null;
  }

  const parsed = Number(normalized);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export function getPodcastReviewEpisodeId(
  item: PodcastReviewItemLike | null | undefined,
): number | null {
  const metadataEpisodeId = parsePositiveInteger(item?.metadata?.episode_id);
  if (metadataEpisodeId !== null) {
    return metadataEpisodeId;
  }

  return parsePositiveInteger(item?.content_scope_id);
}

export function getPodcastReviewLoopWindow(
  signal: PodcastReviewSignalTimingLike | null | undefined,
  tailSeconds = PODCAST_REVIEW_LOOP_TAIL_SECONDS,
  maxStopTimeSeconds?: number | null,
): { startTime: number; stopTime: number } | null {
  if (
    signal?.start_time_seconds == null ||
    signal?.end_time_seconds == null
  ) {
    return null;
  }

  const rawStart = Number(signal?.start_time_seconds);
  const rawEnd = Number(signal?.end_time_seconds);
  if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) {
    return null;
  }

  const startTime = Math.max(0, rawStart);
  const endTime = rawEnd > startTime ? rawEnd : startTime + 0.05;
  const normalizedTail = Number.isFinite(tailSeconds) && tailSeconds > 0 ? tailSeconds : 0;
  const rawStopTime = endTime + normalizedTail;
  const normalizedMaxStopTime =
    typeof maxStopTimeSeconds === "number" &&
    Number.isFinite(maxStopTimeSeconds) &&
    maxStopTimeSeconds > startTime
      ? maxStopTimeSeconds
      : null;

  return {
    startTime,
    stopTime:
      normalizedMaxStopTime != null
        ? Math.min(rawStopTime, normalizedMaxStopTime)
        : rawStopTime,
  };
}
