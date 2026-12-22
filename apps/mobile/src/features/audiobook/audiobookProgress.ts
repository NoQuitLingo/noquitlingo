import type { ContentAnchor } from "@noquitlingo/api";

export type AudiobookProgressSegment = {
  startTime: number;
  endTime: number;
};

export type AudiobookResumeProgress = {
  position_seconds?: number | null;
  track_index?: number | null;
};

export function parseAudiobookStartAtSeconds(
  value: string | string[] | undefined,
): number | null {
  const rawValue = Array.isArray(value) ? value[0] : value;
  if (rawValue === undefined || rawValue.trim() === "") return null;

  const seconds = Number(rawValue);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return seconds;
}

export function getAudiobookResumeSeconds(
  progress: AudiobookResumeProgress | null | undefined,
) {
  if (!progress) return null;
  if (typeof progress.track_index === "number" && progress.track_index !== 0) {
    return null;
  }
  const seconds = progress.position_seconds;
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) {
    return null;
  }
  return seconds;
}

export function clampAudiobookSeekSeconds(
  targetSeconds: number,
  durationSeconds: number | null | undefined,
) {
  const safeTargetSeconds = Number.isFinite(targetSeconds)
    ? Math.max(0, targetSeconds)
    : 0;

  if (
    typeof durationSeconds !== "number" ||
    !Number.isFinite(durationSeconds) ||
    durationSeconds <= 0
  ) {
    return safeTargetSeconds;
  }

  return Math.min(safeTargetSeconds, durationSeconds);
}

export function getAudiobookProgressPercent(
  positionMillis: number,
  durationMillis: number,
) {
  const safePositionMillis = Number.isFinite(positionMillis)
    ? Math.max(0, positionMillis)
    : 0;
  const safeDurationMillis = Number.isFinite(durationMillis)
    ? Math.max(0, durationMillis)
    : 0;

  if (safeDurationMillis <= 0) return 0;
  return Math.max(
    0,
    Math.min(100, (safePositionMillis / safeDurationMillis) * 100),
  );
}

export function buildAudiobookProgressAnchor(
  segments: AudiobookProgressSegment[],
  positionSeconds: number,
): ContentAnchor | null {
  if (!segments.length || !Number.isFinite(positionSeconds)) return null;
  const safePosition = Math.max(0, positionSeconds);
  const activeIndex = segments.findIndex(
    (segment) =>
      safePosition >= segment.startTime &&
      safePosition <= segment.endTime + 0.2,
  );
  if (activeIndex >= 0) {
    return { kind: "sentence", index: activeIndex };
  }

  for (let index = segments.length - 1; index >= 0; index -= 1) {
    if (segments[index].startTime <= safePosition) {
      return { kind: "sentence", index };
    }
  }

  return { kind: "sentence", index: 0 };
}
