export const BOOK_FINALE_HOLD_MS = 3000;

/** Indexed chapter counts belong to the retained document, unlike live learning
 * state. Never infer a terminal chapter from a missing/partial publisher TOC. */
export function isFinalBookChapter(
  sourceId: string,
  metadata?: Record<string, unknown>,
  navigation?: { next?: unknown } | null,
): boolean {
  const match = /^epub:.+:(\d+)$/.exec(sourceId);
  if (!match) return false;
  if (navigation?.next !== undefined) return navigation.next === null;
  const index = metadata?.chapter_index;
  const total = metadata?.total_chapters;
  return (
    typeof index === "number" &&
    Number.isSafeInteger(index) &&
    index >= 0 &&
    typeof total === "number" &&
    Number.isSafeInteger(total) &&
    total > 0 &&
    Number(match[1]) === index &&
    index === total - 1
  );
}

/** Readiness is a threshold, not a visual clamp. Safe inside a UI worklet. */
export function bookFoldForPull(distance: number) {
  "worklet";
  return 0.9 * (1 - Math.exp(-Math.max(0, distance) / 102));
}

export function bookCloseDuration(fold: number) {
  "worklet";
  return Math.max(180, 620 * (1 - Math.max(0, Math.min(1, fold))));
}
