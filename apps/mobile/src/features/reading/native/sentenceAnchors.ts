import type { SentenceAnchorRegistry, SentenceScrollPlan } from "./types";

export const createSentenceAnchorRegistry = (): SentenceAnchorRegistry => ({
  anchors: new Map(),
});

export const registerSentenceOwner = (
  registry: SentenceAnchorRegistry,
  sentenceIndex: number,
  itemIndex: number,
): void => {
  registry.anchors.set(sentenceIndex, {
    ...registry.anchors.get(sentenceIndex),
    itemIndex,
  });
};

export const registerSentenceLayout = (
  registry: SentenceAnchorRegistry,
  sentenceIndex: number,
  offsetWithinItem: number,
  height?: number,
): void => {
  const existing = registry.anchors.get(sentenceIndex);
  if (!existing) {
    return;
  }

  registry.anchors.set(sentenceIndex, {
    ...existing,
    offsetWithinItem,
    height,
  });
};

export const getSentenceScrollPlan = (
  registry: SentenceAnchorRegistry,
  sentenceIndex: number,
): SentenceScrollPlan | null => {
  const anchor = registry.anchors.get(sentenceIndex);
  if (!anchor) {
    return null;
  }

  if (typeof anchor.offsetWithinItem === "number") {
    return {
      kind: "fine",
      sentenceIndex,
      itemIndex: anchor.itemIndex,
      offsetWithinItem: anchor.offsetWithinItem,
      height: anchor.height,
      requiresMeasurement: false,
    };
  }

  return {
    kind: "coarse",
    sentenceIndex,
    itemIndex: anchor.itemIndex,
    requiresMeasurement: true,
  };
};

export const getActiveSentenceIndex = (
  registry: SentenceAnchorRegistry,
  itemOffsets: Map<number, number>,
  scrollOffset: number,
  viewportAnchorOffset: number,
): number | null => {
  const targetOffset = Math.max(scrollOffset + viewportAnchorOffset, 0);
  let containingMatch: { sentenceIndex: number; absoluteOffset: number } | null =
    null;
  let nextMatch: { sentenceIndex: number; absoluteOffset: number } | null = null;
  let previousMatch: { sentenceIndex: number; absoluteOffset: number } | null =
    null;

  registry.anchors.forEach((anchor, sentenceIndex) => {
    if (typeof anchor.offsetWithinItem !== "number") {
      return;
    }

    const itemOffset = itemOffsets.get(anchor.itemIndex);
    if (typeof itemOffset !== "number") {
      return;
    }

    const absoluteOffset = itemOffset + anchor.offsetWithinItem;
    const height = Number(anchor.height ?? 0);

    if (
      Number.isFinite(height) &&
      height > 0 &&
      absoluteOffset <= targetOffset &&
      absoluteOffset + height > targetOffset
    ) {
      if (
        containingMatch === null ||
        absoluteOffset > containingMatch.absoluteOffset ||
        (absoluteOffset === containingMatch.absoluteOffset &&
          sentenceIndex > containingMatch.sentenceIndex)
      ) {
        containingMatch = { sentenceIndex, absoluteOffset };
      }
      return;
    }

    if (absoluteOffset >= targetOffset) {
      if (
        nextMatch === null ||
        absoluteOffset < nextMatch.absoluteOffset ||
        (absoluteOffset === nextMatch.absoluteOffset &&
          sentenceIndex < nextMatch.sentenceIndex)
      ) {
        nextMatch = { sentenceIndex, absoluteOffset };
      }
      return;
    }

    if (
      previousMatch === null ||
      absoluteOffset > previousMatch.absoluteOffset ||
      (absoluteOffset === previousMatch.absoluteOffset &&
        sentenceIndex > previousMatch.sentenceIndex)
    ) {
      previousMatch = { sentenceIndex, absoluteOffset };
    }
  });

  return (
    containingMatch?.sentenceIndex ??
    nextMatch?.sentenceIndex ??
    previousMatch?.sentenceIndex ??
    null
  );
};
