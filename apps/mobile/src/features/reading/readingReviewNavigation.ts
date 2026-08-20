export type ReadingReviewHighlightDirection = "up" | "down";

interface ReadingReviewHighlightCandidate {
  sentenceIndex: number;
}

const normalizeSentenceIndex = (
  value: number | null | undefined,
): number | null => {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return null;
  }
  const normalized = Math.floor(value);
  return normalized >= 0 ? normalized : null;
};

export const getReadingReviewHighlightSentenceIndexes = (
  candidates: ReadingReviewHighlightCandidate[],
  sentenceCount: number,
): number[] => {
  if (!Number.isFinite(sentenceCount) || sentenceCount <= 0) {
    return [];
  }

  const indexes = new Set<number>();
  candidates.forEach((candidate) => {
    const sentenceIndex = normalizeSentenceIndex(candidate.sentenceIndex);
    if (sentenceIndex !== null && sentenceIndex < sentenceCount) {
      indexes.add(sentenceIndex);
    }
  });
  return Array.from(indexes).sort((left, right) => left - right);
};

export const getReadingReviewHighlightNavigationTarget = ({
  sentenceIndexes,
  currentSentenceIndex,
  navigatedSentenceIndex,
  direction,
}: {
  sentenceIndexes: number[];
  currentSentenceIndex: number | null;
  navigatedSentenceIndex: number | null;
  direction: ReadingReviewHighlightDirection;
}): number | null => {
  if (sentenceIndexes.length === 0) {
    return null;
  }

  const normalizedCursor = normalizeSentenceIndex(navigatedSentenceIndex);
  if (normalizedCursor !== null && sentenceIndexes.includes(normalizedCursor)) {
    const cursorIndex = sentenceIndexes.indexOf(normalizedCursor);
    const targetIndex =
      direction === "down" ? cursorIndex + 1 : cursorIndex - 1;
    return sentenceIndexes[targetIndex] ?? null;
  }

  const currentIndex = normalizeSentenceIndex(currentSentenceIndex);
  if (currentIndex === null) {
    return direction === "down"
      ? sentenceIndexes[0]
      : sentenceIndexes[sentenceIndexes.length - 1];
  }

  if (direction === "down") {
    return sentenceIndexes.find((index) => index > currentIndex) ?? null;
  }

  for (let index = sentenceIndexes.length - 1; index >= 0; index -= 1) {
    if (sentenceIndexes[index] < currentIndex) {
      return sentenceIndexes[index];
    }
  }
  return null;
};
