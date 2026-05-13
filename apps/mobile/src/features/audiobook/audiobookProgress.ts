import type { ContentAnchor, ContentProgressResponse } from "@lumoralingo/api";

export type AudiobookProgressSegment = {
  startTime: number;
  endTime: number;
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
  progress: Pick<ContentProgressResponse, "anchor"> | null | undefined,
  segments: AudiobookProgressSegment[],
) {
  const anchor = progress?.anchor;
  if (!anchor || anchor.kind !== "sentence") return null;
  const segment = segments[anchor.index];
  if (!segment) return null;
  return Math.max(0, segment.startTime);
}

export function buildAudiobookProgressAnchor(
  segments: AudiobookProgressSegment[],
  positionSeconds: number,
): ContentAnchor | null {
  if (!segments.length || !Number.isFinite(positionSeconds)) return null;
  const safePosition = Math.max(0, positionSeconds);
  const activeIndex = segments.findIndex(
    (segment) =>
      safePosition >= segment.startTime && safePosition <= segment.endTime + 0.2,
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
