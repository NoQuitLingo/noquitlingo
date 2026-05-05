export type VisualReadingCardState =
  | "continue"
  | "new"
  | "completed"
  | "unreadable";

export interface VisualReadingProgressLike {
  anchor?: { kind?: string; index?: number } | null;
  updated_at?: string | null;
  is_completed?: boolean;
  completed_at?: string | null;
}

export interface VisualReadingItemLike {
  id?: string | null;
  filename?: string | null;
  title?: string | null;
  page_count?: number | null;
  metadata?: Record<string, unknown> | null;
  progress?: VisualReadingProgressLike | null;
  card_state?: string | null;
  last_read_at?: string | null;
  is_completed?: boolean;
  completed_at?: string | null;
}

export interface VisualReadingProgressInfo {
  label: string;
  percent: number;
  index: number;
  pageCount: number;
}

const STATE_RANK: Record<VisualReadingCardState, number> = {
  continue: 0,
  new: 1,
  completed: 2,
  unreadable: 3,
};

const isVisualReadingCardState = (value: unknown): value is VisualReadingCardState =>
  value === "continue" ||
  value === "new" ||
  value === "completed" ||
  value === "unreadable";

const getPageCount = (item: VisualReadingItemLike) => {
  const pageCount = Number(item.page_count || 0);
  return Number.isFinite(pageCount) ? Math.max(0, Math.floor(pageCount)) : 0;
};

const getBoundedPageIndex = (index: number, pageCount: number) => {
  if (!Number.isFinite(index) || pageCount <= 0) return 0;
  return Math.max(0, Math.min(Math.floor(index), pageCount - 1));
};

export const getVisualReadingProblemText = (
  item: VisualReadingItemLike,
): string | null => {
  const metadata = item.metadata && typeof item.metadata === "object" ? item.metadata : {};
  const problemLabel = metadata.problem_label;
  if (typeof problemLabel === "string" && problemLabel.trim()) {
    return problemLabel.trim();
  }
  const problemReason = metadata.problem_reason;
  if (problemReason === "missing_file") return "Missing file";
  if (problemReason === "no_readable_pages") return "No readable image pages";
  if (problemReason === "unsupported_format") return "Unsupported format";
  if (problemReason === "unreadable_archive") return "Unreadable archive";
  const error = metadata.error;
  if (typeof error === "string" && error.trim()) return error.trim();
  if (getPageCount(item) <= 0) {
    return "No readable image pages were found in this archive.";
  }
  return null;
};

export const getVisualReadingProgressInfo = (
  item: VisualReadingItemLike,
): VisualReadingProgressInfo | null => {
  const pageCount = getPageCount(item);
  const anchor = item.progress?.anchor;
  if (pageCount <= 0 || anchor?.kind !== "page") return null;
  const index = getBoundedPageIndex(Number(anchor.index ?? 0), pageCount);
  return {
    label: `Page ${index + 1}/${pageCount}`,
    percent: Math.max(0, Math.min(100, Math.round(((index + 1) / pageCount) * 100))),
    index,
    pageCount,
  };
};

export const deriveVisualReadingCardState = (
  item: VisualReadingItemLike,
): VisualReadingCardState => {
  if (getVisualReadingProblemText(item)) return "unreadable";
  if (isVisualReadingCardState(item.card_state)) return item.card_state;

  const pageCount = getPageCount(item);
  const progress = item.progress;
  const anchor = progress?.anchor;
  if (item.is_completed || progress?.is_completed) return "completed";
  if (anchor?.kind !== "page") return "new";

  const index = getBoundedPageIndex(Number(anchor.index ?? 0), pageCount);
  if (pageCount > 0 && index + 1 >= pageCount) return "completed";
  if (index > 0) return "continue";
  return "new";
};

const getSortTime = (item: VisualReadingItemLike) => {
  const value =
    item.last_read_at || item.progress?.updated_at || item.completed_at || item.progress?.completed_at;
  if (!value) return 0;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : 0;
};

const getTitle = (item: VisualReadingItemLike) =>
  String(item.title || item.filename || item.id || "").toLocaleLowerCase();

export const sortVisualReadingItems = <T extends VisualReadingItemLike>(
  items: T[],
): T[] =>
  [...items].sort((a, b) => {
    const stateA = deriveVisualReadingCardState(a);
    const stateB = deriveVisualReadingCardState(b);
    const rankDelta = STATE_RANK[stateA] - STATE_RANK[stateB];
    if (rankDelta !== 0) return rankDelta;
    if (stateA === "continue" || stateA === "completed") {
      return getSortTime(b) - getSortTime(a);
    }
    return getTitle(a).localeCompare(getTitle(b));
  });
