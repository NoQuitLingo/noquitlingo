interface SegmentTimeRange {
  index: number;
  startTime: number;
  endTime: number;
}

export interface ReplayWindow {
  startTime: number;
  endTime: number;
}

export interface UnclearMarkReplaySelection<T extends SegmentTimeRange> {
  targetSegment: T | null;
  anchorTime: number;
  replayWindow: ReplayWindow | null;
}

const SEGMENT_EDGE_EPSILON_SECONDS = 0.02;
const SEGMENT_END_GRACE_SECONDS = 0.2;
const PREVIOUS_SEGMENT_LOOKBACK_GRACE_SECONDS = 0.15;
const MARK_REPLAY_TAIL_SECONDS = 2;

export const DEFAULT_UNCLEAR_MARK_REWIND_SECONDS = 4;
export const MIN_FOCUS_REPLAY_WINDOW_SECONDS = 2.4;

export const resolveUnclearMarkAnchorTime = (
  currentTime: number,
  rewindSeconds = DEFAULT_UNCLEAR_MARK_REWIND_SECONDS,
): number => {
  const safeCurrent = Number.isFinite(currentTime) ? Number(currentTime) : 0;
  const safeRewind = Number.isFinite(rewindSeconds)
    ? Math.max(0, rewindSeconds)
    : DEFAULT_UNCLEAR_MARK_REWIND_SECONDS;
  return Math.max(0, safeCurrent - safeRewind);
};

const toSafeRange = (segment: SegmentTimeRange) => {
  const start = Math.max(0, Number(segment.startTime) || 0);
  const rawEnd = Number(segment.endTime) || start;
  const end = rawEnd > start ? rawEnd : start + 0.05;
  return { start, end };
};

export const pickSegmentForUnclearMark = <T extends SegmentTimeRange>(
  segments: T[],
  anchorTime: number,
): T | null => {
  if (!Array.isArray(segments) || segments.length === 0) {
    return null;
  }

  const safeAnchor = Math.max(0, Number(anchorTime) || 0);

  let inRangeMatch: T | null = null;
  for (const segment of segments) {
    const { start, end } = toSafeRange(segment);
    if (
      safeAnchor >= start - SEGMENT_EDGE_EPSILON_SECONDS &&
      safeAnchor <= end + SEGMENT_END_GRACE_SECONDS
    ) {
      if (!inRangeMatch || start >= inRangeMatch.startTime) {
        inRangeMatch = segment;
      }
    }
  }
  if (inRangeMatch) {
    return inRangeMatch;
  }

  let nearestPrevious: T | null = null;
  for (const segment of segments) {
    const { start } = toSafeRange(segment);
    if (start <= safeAnchor + PREVIOUS_SEGMENT_LOOKBACK_GRACE_SECONDS) {
      if (!nearestPrevious || start >= nearestPrevious.startTime) {
        nearestPrevious = segment;
      }
    }
  }
  if (nearestPrevious) {
    return nearestPrevious;
  }

  let nearestByStart = segments[0];
  let bestDelta = Math.abs(toSafeRange(nearestByStart).start - safeAnchor);
  for (const segment of segments) {
    const delta = Math.abs(toSafeRange(segment).start - safeAnchor);
    if (delta < bestDelta) {
      nearestByStart = segment;
      bestDelta = delta;
    }
  }

  return nearestByStart;
};

const sortByStartTime = <T extends SegmentTimeRange>(segments: T[]): T[] => {
  return [...segments].sort((a, b) => {
    const aStart = toSafeRange(a).start;
    const bStart = toSafeRange(b).start;
    if (aStart !== bStart) {
      return aStart - bStart;
    }
    return a.index - b.index;
  });
};

export const resolveReplayWindowForSegment = <T extends SegmentTimeRange>(
  segments: T[],
  targetSegment: T,
  minWindowSeconds = MIN_FOCUS_REPLAY_WINDOW_SECONDS,
): ReplayWindow => {
  const ordered = sortByStartTime(segments);
  const targetIndex = ordered.findIndex((segment) => segment === targetSegment);
  const normalizedTarget = toSafeRange(targetSegment);
  const safeWindow = Number.isFinite(minWindowSeconds)
    ? Math.max(0.6, Number(minWindowSeconds))
    : MIN_FOCUS_REPLAY_WINDOW_SECONDS;

  if (targetIndex < 0) {
    return {
      startTime: normalizedTarget.start,
      endTime: normalizedTarget.end,
    };
  }

  let startTime = normalizedTarget.start;
  let endTime = normalizedTarget.end;
  let left = targetIndex - 1;
  let right = targetIndex + 1;

  while (
    endTime - startTime < safeWindow &&
    (left >= 0 || right < ordered.length)
  ) {
    if (left >= 0) {
      startTime = Math.min(startTime, toSafeRange(ordered[left]).start);
      left -= 1;
      if (endTime - startTime >= safeWindow) {
        break;
      }
    }

    if (right < ordered.length) {
      endTime = Math.max(endTime, toSafeRange(ordered[right]).end);
      right += 1;
    }
  }

  return { startTime, endTime };
};

export const getReplayWindowSegmentIndexes = <T extends SegmentTimeRange>(
  segments: T[],
  replayWindow: ReplayWindow,
): number[] => {
  const startTime = Math.max(0, Number(replayWindow.startTime) || 0);
  const endTime = Math.max(
    startTime,
    Number(replayWindow.endTime) || startTime,
  );
  return segments
    .filter((segment) => {
      const range = toSafeRange(segment);
      return range.end > startTime && range.start < endTime;
    })
    .map((segment) => segment.index);
};

export const resolveUnclearMarkReplaySelection = <T extends SegmentTimeRange>(
  segments: T[],
  currentTime: number,
  rewindSeconds = DEFAULT_UNCLEAR_MARK_REWIND_SECONDS,
  minWindowSeconds = MIN_FOCUS_REPLAY_WINDOW_SECONDS,
): UnclearMarkReplaySelection<T> => {
  const anchorTime = resolveUnclearMarkAnchorTime(currentTime, rewindSeconds);
  const targetSegment = pickSegmentForUnclearMark(segments, currentTime);

  if (!targetSegment) {
    return {
      targetSegment: null,
      anchorTime,
      replayWindow: null,
    };
  }

  const baseWindow = resolveReplayWindowForSegment(
    segments,
    targetSegment,
    minWindowSeconds,
  );
  const startTime = anchorTime;
  const safeCurrent = Number.isFinite(currentTime)
    ? Math.max(0, Number(currentTime))
    : 0;
  const replayTailEnd = safeCurrent + MARK_REPLAY_TAIL_SECONDS;
  const rawEnd = Math.max(
    Math.min(baseWindow.endTime, replayTailEnd),
    safeCurrent,
  );
  const endTime = rawEnd > startTime ? rawEnd : startTime + 0.05;

  return {
    targetSegment,
    anchorTime,
    replayWindow: {
      startTime,
      endTime,
    },
  };
};
