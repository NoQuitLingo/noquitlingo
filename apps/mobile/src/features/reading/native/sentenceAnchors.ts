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
): void => {
  const existing = registry.anchors.get(sentenceIndex);
  if (!existing) {
    return;
  }

  registry.anchors.set(sentenceIndex, {
    ...existing,
    offsetWithinItem,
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
  let bestMatch: { sentenceIndex: number; distance: number } | null = null;

  registry.anchors.forEach((anchor, sentenceIndex) => {
    if (typeof anchor.offsetWithinItem !== "number") {
      return;
    }

    const itemOffset = itemOffsets.get(anchor.itemIndex);
    if (typeof itemOffset !== "number") {
      return;
    }

    const absoluteOffset = itemOffset + anchor.offsetWithinItem;
    const distance = Math.abs(absoluteOffset - targetOffset);

    if (
      bestMatch === null ||
      distance < bestMatch.distance ||
      (distance === bestMatch.distance && sentenceIndex < bestMatch.sentenceIndex)
    ) {
      bestMatch = { sentenceIndex, distance };
    }
  });

  return bestMatch?.sentenceIndex ?? null;
};
