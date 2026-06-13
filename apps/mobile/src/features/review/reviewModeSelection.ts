// Pure active-mode selection for the mobile review hub. Mirrors the web
// workspace selection rules in apps/web/src/views/reviewWorkspace/workspaceData.ts
// so Web and Mobile keep the same user decisions even though the presentation
// differs. Keep this dependency-free so it stays unit-testable.

export type ReviewModeId = "sentence" | "reading" | "podcast";

export const REVIEW_MODE_ORDER: ReviewModeId[] = [
  "sentence",
  "reading",
  "podcast",
];

export interface ReviewDueCounts {
  sentence: number;
  reading: number;
  podcast: number;
}

// "article" is the user-facing label for the reading queue, so accept it as an
// alias for deep links such as /review?tab=article.
export const normalizeReviewTab = (
  tab: string | null | undefined,
): ReviewModeId | null => {
  if (tab === "sentence") return "sentence";
  if (tab === "reading" || tab === "article") return "reading";
  if (tab === "podcast") return "podcast";
  return null;
};

export const getFirstDueReviewMode = (
  due: ReviewDueCounts,
): ReviewModeId | null =>
  REVIEW_MODE_ORDER.find((mode) => due[mode] > 0) || null;

export const isAllReviewQueuesEmpty = (due: ReviewDueCounts): boolean =>
  REVIEW_MODE_ORDER.every((mode) => due[mode] <= 0);

// Entry priority: URL tab, then the recently used mode, then the first mode
// with due content. When every queue is empty the hub shows the unified empty
// state instead of a mode.
export const selectReviewMode = (
  due: ReviewDueCounts,
  urlMode: ReviewModeId | null,
  recentMode: ReviewModeId | null,
): ReviewModeId | null => {
  if (isAllReviewQueuesEmpty(due)) return null;
  if (urlMode) return urlMode;
  if (recentMode) return recentMode;
  return getFirstDueReviewMode(due);
};
