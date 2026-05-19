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
  const isScrollable = contentHeight > viewportHeight + epsilon;
  const isAtTrueBottom =
    isScrollable &&
    input.offsetY + viewportHeight >= contentHeight - epsilon;
  const isCompleteNoScroll = !isScrollable;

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
