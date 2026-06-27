interface UnclearMarkPlaybackSegment {
  index: number;
  text?: string;
  sentences?: string[];
  startTime: number;
  endTime?: number;
}

interface UnclearMarkPlaybackParams {
  startTime: number;
  markedAtTime?: number;
  sentenceStartTime?: number;
  sentenceIndex: number;
  sentence?: string;
  segments?: UnclearMarkPlaybackSegment[];
  playbackRate?: number;
}

interface UnclearMarkPlaybackRequest {
  startTime: number;
  sentenceIndex: number;
  playbackRate: number;
}

export const UNCLEAR_MARK_SENTENCE_START_THRESHOLD_SECONDS = 3;
const SEGMENT_TIME_MATCH_TOLERANCE_SECONDS = 0.35;

function toFinitePlaybackTime(value: number | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function normalizePlaybackSentenceText(value: string | undefined): string {
  return (value || "").replace(/\s+/g, " ").trim().toLowerCase();
}

function getPlaybackSegmentSentenceText(
  segment: UnclearMarkPlaybackSegment,
): string {
  const sentence = Array.isArray(segment.sentences) ? segment.sentences[0] : "";
  return normalizePlaybackSentenceText(sentence || segment.text);
}

function getPlaybackSegmentStartTime(
  segment: UnclearMarkPlaybackSegment | undefined,
): number | null {
  if (!segment) return null;
  const startTime = toFinitePlaybackTime(segment.startTime);
  return startTime == null ? null : Math.max(0, startTime);
}

function getPlaybackSegmentTimeRange(segment: UnclearMarkPlaybackSegment): {
  start: number;
  end: number;
} {
  const start = getPlaybackSegmentStartTime(segment) ?? 0;
  const rawEnd = toFinitePlaybackTime(segment.endTime) ?? start;
  const end = rawEnd > start ? rawEnd : start + 0.05;
  return { start, end };
}

function resolveSegmentStartAtPlaybackTime(
  segments: UnclearMarkPlaybackSegment[],
  timeSeconds: number | null,
): number | null {
  if (timeSeconds == null) return null;

  let matchingStart: number | null = null;
  let matchingEnd = -Infinity;

  for (const segment of segments) {
    const { start, end } = getPlaybackSegmentTimeRange(segment);
    if (
      timeSeconds >= start - SEGMENT_TIME_MATCH_TOLERANCE_SECONDS &&
      timeSeconds < end + SEGMENT_TIME_MATCH_TOLERANCE_SECONDS &&
      (matchingStart == null ||
        start > matchingStart ||
        (start === matchingStart && end > matchingEnd))
    ) {
      matchingStart = start;
      matchingEnd = end;
    }
  }

  return matchingStart;
}

function resolveUnclearMarkSentenceStartTime(
  params: UnclearMarkPlaybackParams,
): number | null {
  const segments = Array.isArray(params.segments) ? params.segments : [];
  if (!segments.length) return null;

  const sentenceIndex = Number.isFinite(params.sentenceIndex)
    ? params.sentenceIndex
    : null;
  const targetText = normalizePlaybackSentenceText(params.sentence);
  const indexedSegment =
    sentenceIndex != null
      ? segments.find((segment) => segment.index === sentenceIndex) ??
        (Number.isInteger(sentenceIndex) ? segments[sentenceIndex] : undefined)
      : undefined;

  if (
    indexedSegment &&
    (!targetText || getPlaybackSegmentSentenceText(indexedSegment) === targetText)
  ) {
    return getPlaybackSegmentStartTime(indexedSegment);
  }

  const markTime =
    toFinitePlaybackTime(params.markedAtTime) ??
    toFinitePlaybackTime(params.startTime);
  const timeMatchedStart = resolveSegmentStartAtPlaybackTime(segments, markTime);
  if (timeMatchedStart != null) {
    return timeMatchedStart;
  }

  if (targetText) {
    const textMatches = segments.filter(
      (segment) => getPlaybackSegmentSentenceText(segment) === targetText,
    );
    if (textMatches.length > 0) {
      const matchedSegment =
        sentenceIndex == null
          ? textMatches[0]
          : [...textMatches].sort(
              (left, right) =>
                Math.abs(left.index - sentenceIndex) -
                Math.abs(right.index - sentenceIndex),
            )[0];
      return getPlaybackSegmentStartTime(matchedSegment);
    }
  }

  return getPlaybackSegmentStartTime(indexedSegment);
}

function resolveUnclearMarkPlaybackStartTime(
  params: UnclearMarkPlaybackParams,
): number {
  const fallbackStart = Math.max(0, toFinitePlaybackTime(params.startTime) ?? 0);
  const markTime = toFinitePlaybackTime(params.markedAtTime) ?? fallbackStart;
  const sentenceStart =
    toFinitePlaybackTime(params.sentenceStartTime) ??
    resolveUnclearMarkSentenceStartTime(params);

  if (
    sentenceStart != null &&
    Math.abs(markTime - sentenceStart) <=
      UNCLEAR_MARK_SENTENCE_START_THRESHOLD_SECONDS
  ) {
    return Math.max(0, sentenceStart);
  }

  return fallbackStart;
}

export function buildUnclearMarkPlaybackRequest(
  params: UnclearMarkPlaybackParams,
): UnclearMarkPlaybackRequest {
  return {
    startTime: resolveUnclearMarkPlaybackStartTime(params),
    sentenceIndex: params.sentenceIndex,
    playbackRate:
      typeof params.playbackRate === "number" ? params.playbackRate : 1,
  };
}
