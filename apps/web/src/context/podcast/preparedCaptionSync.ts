export interface PreparedCaptionSegment {
  startTime: number;
  endTime: number;
  text: string;
}

export interface PreparedCaptionDisplay {
  partialText: string;
  recentSegments: string[];
}

const ACTIVE_CAPTION_END_GRACE_SECONDS = 0.2;
const PREPARED_CAPTION_COVERAGE_GRACE_SECONDS = 2;
const MAX_RECENT_PREPARED_CAPTIONS = 2;

function toFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" && !value.trim()) return null;

  const numberValue = typeof value === "number" ? value : Number(value);
  return Number.isFinite(numberValue) ? numberValue : null;
}

function normalizeCaptionText(value: unknown): string {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
}

export function extractPreparedCaptionSegments(
  bundle: unknown,
): PreparedCaptionSegment[] {
  if (!bundle || typeof bundle !== "object") return [];

  const blocks = (bundle as { blocks?: unknown }).blocks;
  if (!Array.isArray(blocks)) return [];

  return blocks
    .flatMap((block): PreparedCaptionSegment[] => {
      if (!block || typeof block !== "object") return [];

      const candidate = block as Record<string, unknown>;
      if (candidate.type !== "audio_segment") return [];

      const text = normalizeCaptionText(candidate.text);
      const startTime = toFiniteNumber(candidate.start_time);
      const rawEndTime = toFiniteNumber(candidate.end_time);
      if (!text || startTime === null || rawEndTime === null) return [];

      const normalizedStartTime = Math.max(0, startTime);
      return [
        {
          startTime: normalizedStartTime,
          endTime: Math.max(normalizedStartTime + 0.05, rawEndTime),
          text,
        },
      ];
    })
    .sort(
      (left, right) =>
        left.startTime - right.startTime || left.endTime - right.endTime,
    );
}

function findLastStartedSegmentIndex(
  segments: readonly PreparedCaptionSegment[],
  currentTime: number,
): number {
  let low = 0;
  let high = segments.length - 1;
  let result = -1;

  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    if (segments[middle].startTime <= currentTime) {
      result = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }

  return result;
}

export function hasPreparedCaptionCoverageAtTime(
  segments: readonly PreparedCaptionSegment[],
  currentTime: number,
): boolean {
  if (segments.length === 0) return false;

  const normalizedTime = Number.isFinite(currentTime)
    ? Math.max(0, currentTime)
    : 0;
  const finalSegment = segments[segments.length - 1];
  return (
    normalizedTime <=
    finalSegment.endTime + PREPARED_CAPTION_COVERAGE_GRACE_SECONDS
  );
}

export function getPreparedCaptionDisplay(
  segments: readonly PreparedCaptionSegment[],
  currentTime: number,
): PreparedCaptionDisplay {
  if (segments.length === 0) {
    return { partialText: "", recentSegments: [] };
  }

  const normalizedTime = Number.isFinite(currentTime)
    ? Math.max(0, currentTime)
    : 0;
  const candidateIndex = findLastStartedSegmentIndex(segments, normalizedTime);
  const candidate = candidateIndex >= 0 ? segments[candidateIndex] : null;
  const activeIndex =
    candidate &&
    normalizedTime <= candidate.endTime + ACTIVE_CAPTION_END_GRACE_SECONDS
      ? candidateIndex
      : -1;
  const recentEnd = activeIndex >= 0 ? activeIndex : candidateIndex + 1;
  const recentStart = Math.max(0, recentEnd - MAX_RECENT_PREPARED_CAPTIONS);

  return {
    partialText: activeIndex >= 0 ? segments[activeIndex].text : "",
    recentSegments: segments
      .slice(recentStart, Math.max(recentStart, recentEnd))
      .map((segment) => segment.text),
  };
}
