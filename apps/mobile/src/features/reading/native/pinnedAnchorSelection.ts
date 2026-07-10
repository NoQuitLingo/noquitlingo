export interface PinnedAnchorRange {
  sentenceStartIndex: number | null;
  sentenceEndIndex: number | null;
}

export interface PinnedAnchorInput {
  range: PinnedAnchorRange;
  offsetY: number;
  viewportHeight: number;
  contentHeight: number;
  isFinalChunkMounted: boolean;
  epsilon?: number;
}

export interface PinnedAnchorOutput {
  anchor: number | null;
  shouldAppendMore: boolean;
}

export interface PinnedAnchorPublishInput {
  anchor: number | null;
  lastAnchor: number | null;
  forcePublish?: boolean;
}

const defaultEpsilon = 1;

export function resolvePinnedCurrentSentenceAnchor(
  input: PinnedAnchorInput,
): PinnedAnchorOutput {
  const epsilon = input.epsilon ?? defaultEpsilon;
  const start = input.range.sentenceStartIndex;
  const end = input.range.sentenceEndIndex;

  if (start === null && end === null) {
    return { anchor: null, shouldAppendMore: false };
  }

  const viewportHeight = Math.max(0, input.viewportHeight);
  const contentHeight = Math.max(0, input.contentHeight);
  const hasStableGeometry = viewportHeight > 0 && contentHeight > 0;
  const isScrollable =
    hasStableGeometry && contentHeight > viewportHeight + epsilon;
  const isAtTrueBottom =
    hasStableGeometry &&
    isScrollable &&
    input.offsetY + viewportHeight >= contentHeight - epsilon;
  const isCompleteNoScroll = hasStableGeometry && !isScrollable;

  if (input.isFinalChunkMounted && (isAtTrueBottom || isCompleteNoScroll)) {
    if (end !== null) {
      return { anchor: end, shouldAppendMore: false };
    }
    return { anchor: start, shouldAppendMore: false };
  }

  if (!input.isFinalChunkMounted && (isAtTrueBottom || isCompleteNoScroll)) {
    return {
      anchor: start ?? end,
      shouldAppendMore: true,
    };
  }

  return { anchor: start ?? end, shouldAppendMore: false };
}

export function shouldPublishPinnedAnchor(
  input: PinnedAnchorPublishInput,
): boolean {
  return (
    input.anchor !== null &&
    (input.forcePublish === true || input.anchor !== input.lastAnchor)
  );
}
