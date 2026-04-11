export const COLLOCATION_SEGMENT_VISIBILITY_RADIUS = 12;

export interface SegmentRange {
  start: number;
  end: number;
}

export function snapSegmentRangeToVisibilityBuckets(
  range: SegmentRange,
  segmentsLength: number,
  bucketSize = COLLOCATION_SEGMENT_VISIBILITY_RADIUS,
): SegmentRange {
  const normalizedBucketSize = Math.max(1, Math.floor(bucketSize));
  const start = Math.max(
    0,
    Math.floor(Math.max(0, range.start) / normalizedBucketSize) *
      normalizedBucketSize,
  );
  const end = Math.min(
    segmentsLength,
    Math.ceil(Math.max(start, range.end) / normalizedBucketSize) *
      normalizedBucketSize,
  );
  return {
    start,
    end: Math.max(start, end),
  };
}

interface CollocationVisibilitySegmentRangeParams {
  activeSegmentIndex: number;
  segmentsLength: number;
  radius?: number;
  viewportRange?: SegmentRange | null;
}

interface SegmentVisibilityParams extends CollocationVisibilitySegmentRangeParams {
  segmentIndex: number;
}

export function getCollocationVisibilitySegmentRange({
  activeSegmentIndex,
  segmentsLength,
  radius = COLLOCATION_SEGMENT_VISIBILITY_RADIUS,
}: CollocationVisibilitySegmentRangeParams): {
  start: number;
  end: number;
} {
  if (segmentsLength <= 0) {
    return { start: 0, end: 0 };
  }

  const clampedActiveSegmentIndex = Math.max(
    0,
    Math.min(activeSegmentIndex, segmentsLength - 1),
  );
  const normalizedRadius = Math.max(0, Math.floor(radius));

  return {
    start: Math.max(0, clampedActiveSegmentIndex - normalizedRadius),
    end: Math.min(
      segmentsLength,
      clampedActiveSegmentIndex + normalizedRadius + 1,
    ),
  };
}

function clampSegmentRange(
  range: SegmentRange,
  segmentsLength: number,
): SegmentRange | null {
  if (segmentsLength <= 0) return null;
  const start = Math.max(0, Math.min(range.start, segmentsLength));
  const end = Math.max(start, Math.min(range.end, segmentsLength));
  if (end <= start) return null;
  return { start, end };
}

export function getCollocationVisibilitySegmentRanges({
  activeSegmentIndex,
  segmentsLength,
  radius = COLLOCATION_SEGMENT_VISIBILITY_RADIUS,
  viewportRange,
}: CollocationVisibilitySegmentRangeParams): SegmentRange[] {
  const activeRange = getCollocationVisibilitySegmentRange({
    activeSegmentIndex,
    segmentsLength,
    radius,
  });

  const ranges = [activeRange];
  if (viewportRange) {
    const clampedViewportRange = clampSegmentRange(
      viewportRange,
      segmentsLength,
    );
    if (clampedViewportRange) {
      ranges.push(clampedViewportRange);
    }
  }

  ranges.sort((a, b) => a.start - b.start);

  return ranges.reduce<SegmentRange[]>((merged, range) => {
    const previous = merged[merged.length - 1];
    if (!previous) {
      merged.push(range);
      return merged;
    }

    if (range.start <= previous.end) {
      previous.end = Math.max(previous.end, range.end);
      return merged;
    }

    merged.push(range);
    return merged;
  }, []);
}

export function isSegmentWithinCollocationVisibilityRange({
  segmentIndex,
  activeSegmentIndex,
  segmentsLength,
  radius,
  viewportRange,
}: SegmentVisibilityParams): boolean {
  const ranges = getCollocationVisibilitySegmentRanges({
    activeSegmentIndex,
    segmentsLength,
    radius,
    viewportRange,
  });
  return ranges.some(
    (range) => segmentIndex >= range.start && segmentIndex < range.end,
  );
}
