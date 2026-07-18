import type {
  BookmarkedSentence,
  LookupItem,
  UnclearMark,
} from "./useStudyBasket";

export type StudyBasketNavigationDirection = "previous" | "next";

export function getAdjacentStudyBasketItemKey({
  direction,
  selectedStudyBasketItemKey,
  anchorStudyBasketItemKey,
  lookupItems,
  bookmarkedSentences,
  sortedUnclearMarks,
}: {
  direction: StudyBasketNavigationDirection;
  selectedStudyBasketItemKey: string | null;
  anchorStudyBasketItemKey: string | null;
  lookupItems: LookupItem[];
  bookmarkedSentences: BookmarkedSentence[];
  sortedUnclearMarks: UnclearMark[];
}): string | null {
  const itemKeys = [
    ...lookupItems.map((item) => `lookup:${item.key}`),
    ...bookmarkedSentences.map((item) => `sentence:${item.key}`),
    ...sortedUnclearMarks.map((item) => `unclear:${item.key}`),
  ];
  if (itemKeys.length === 0) return null;

  const selectedIndex = selectedStudyBasketItemKey
    ? itemKeys.indexOf(selectedStudyBasketItemKey)
    : -1;
  if (selectedIndex < 0) {
    const anchorIndex = anchorStudyBasketItemKey
      ? itemKeys.indexOf(anchorStudyBasketItemKey)
      : -1;
    if (anchorIndex >= 0) {
      const adjacentAnchorIndex =
        anchorIndex + (direction === "next" ? 1 : -1);
      return itemKeys[adjacentAnchorIndex] ?? null;
    }
    return direction === "next" ? itemKeys[0] : itemKeys[itemKeys.length - 1];
  }

  const nextIndex = selectedIndex + (direction === "next" ? 1 : -1);
  return itemKeys[nextIndex] ?? null;
}
