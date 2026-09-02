export type VisualReadingCardState =
  "continue" | "new" | "completed" | "unreadable";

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

export interface VisualPageRefLike {
  index?: number | null;
  asset_path?: string | null;
  thumbnail_asset_path?: string | null;
  width?: number | null;
  height?: number | null;
}

export interface VisualPageBlockLike {
  type?: string | null;
  page_index?: number | null;
  image_path?: string | null;
  image_width?: number | null;
  image_height?: number | null;
  alt?: string | null;
}

export interface VisualPageBundleLike {
  metadata?: {
    page_refs?: readonly VisualPageRefLike[] | null;
  } | null;
  blocks?: readonly VisualPageBlockLike[] | null;
}

export interface NormalizedVisualPage {
  index: number;
  assetPath: string;
  thumbnailAssetPath?: string;
  width?: number | null;
  height?: number | null;
  alt?: string | null;
}

export interface VisualReadingActivityRequestOptions {
  sourceType: "comic" | "pdf";
  sourceId: string;
  localDate: string;
  activeSecondsDelta: number;
}

const STATE_RANK: Record<VisualReadingCardState, number> = {
  continue: 0,
  new: 1,
  completed: 2,
  unreadable: 3,
};

const isVisualReadingCardState = (
  value: unknown,
): value is VisualReadingCardState =>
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

const hasUsableAssetPath = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

const getVisualPageIndex = (value: unknown, fallbackIndex: number) =>
  typeof value === "number" && Number.isFinite(value) ? value : fallbackIndex;

export const normalizeVisualPages = (
  bundle: VisualPageBundleLike,
): NormalizedVisualPage[] => {
  const pageRefs = (bundle.metadata?.page_refs ?? [])
    .filter((page) => hasUsableAssetPath(page.asset_path))
    .map((page, fallbackIndex) => ({
      index: getVisualPageIndex(page.index, fallbackIndex),
      assetPath: String(page.asset_path),
      ...(hasUsableAssetPath(page.thumbnail_asset_path)
        ? { thumbnailAssetPath: page.thumbnail_asset_path }
        : {}),
      width: page.width,
      height: page.height,
      alt: `Page ${fallbackIndex + 1}`,
    }));

  if (pageRefs.length > 0) {
    return pageRefs.sort((a, b) => a.index - b.index);
  }

  return (bundle.blocks ?? [])
    .filter(
      (block) => block.type === "image" && hasUsableAssetPath(block.image_path),
    )
    .map((block, fallbackIndex) => ({
      index: getVisualPageIndex(block.page_index, fallbackIndex),
      assetPath: String(block.image_path),
      width: block.image_width,
      height: block.image_height,
      alt: block.alt,
    }))
    .sort((a, b) => a.index - b.index);
};

export const buildVisualReadingActivityRequest = ({
  sourceType,
  sourceId,
  localDate,
  activeSecondsDelta,
}: VisualReadingActivityRequestOptions) => ({
  source_type: sourceType,
  source_id: sourceId,
  mode: "reading" as const,
  local_date: localDate,
  active_seconds_delta: activeSecondsDelta,
});

export const getVisualReadingProblemText = (
  item: VisualReadingItemLike,
): string | null => {
  const metadata =
    item.metadata && typeof item.metadata === "object" ? item.metadata : {};
  const problemReason = metadata.problem_reason;
  if (problemReason === "missing_file") return "Missing file";
  if (problemReason === "no_readable_pages") return "No readable image pages";
  if (problemReason === "unsupported_format") return "Unsupported format";
  if (problemReason === "unreadable_archive") return "Unreadable archive";
  const problemLabel = metadata.problem_label;
  const error = metadata.error;
  if (
    (typeof problemLabel === "string" && problemLabel.trim()) ||
    (typeof error === "string" && error.trim())
  ) {
    return "This file couldn't be read.";
  }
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
    percent: Math.max(
      0,
      Math.min(100, Math.round(((index + 1) / pageCount) * 100)),
    ),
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
    item.last_read_at ||
    item.progress?.updated_at ||
    item.completed_at ||
    item.progress?.completed_at;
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
