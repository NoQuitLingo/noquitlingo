export type ActiveSegmentLookupOptions = {
  toleranceSeconds?: number;
  previousIndex?: number | null;
};

export function getReusableActiveSegmentPreviousIndex<T>(
  segments: readonly T[],
  previousSegments: readonly T[] | null,
  previousIndex: number | null | undefined,
) {
  if (
    previousSegments !== segments ||
    previousIndex === null ||
    previousIndex === undefined ||
    !Number.isInteger(previousIndex) ||
    previousIndex < 0 ||
    previousIndex >= segments.length
  ) {
    return null;
  }

  return previousIndex;
}

/**
 * Looks up transcript segments sorted by ascending startTime.
 */
export function findActiveSegmentIndexByTime<
  T extends { startTime: number; endTime: number },
>(
  segments: readonly T[],
  timeSeconds: number,
  options: ActiveSegmentLookupOptions = {},
): number | null {
  if (segments.length === 0 || !Number.isFinite(timeSeconds)) {
    return null;
  }

  const toleranceSeconds = Math.max(0, options.toleranceSeconds ?? 0.2);
  const containsTime = (segment: T) =>
    timeSeconds >= segment.startTime - toleranceSeconds &&
    timeSeconds <= segment.endTime + toleranceSeconds;
  const indexMatches = (index: number) =>
    index >= 0 && index < segments.length && containsTime(segments[index]);

  if (options.previousIndex !== null && options.previousIndex !== undefined) {
    const previousIndex = options.previousIndex;
    for (const candidateIndex of [
      previousIndex,
      previousIndex - 1,
      previousIndex + 1,
    ]) {
      if (indexMatches(candidateIndex)) {
        return candidateIndex;
      }
    }
  }

  let low = 0;
  let high = segments.length - 1;
  let candidateIndex = -1;
  const latestAllowedStart = timeSeconds + toleranceSeconds;

  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    if (segments[middle].startTime <= latestAllowedStart) {
      candidateIndex = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }

  let matchIndex: number | null = null;
  for (let index = candidateIndex; index >= 0; index -= 1) {
    const segment = segments[index];
    if (containsTime(segment)) {
      matchIndex = index;
      continue;
    }
  }

  return matchIndex;
}
