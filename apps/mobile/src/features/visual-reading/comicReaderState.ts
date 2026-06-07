import type { ContentProgressRequest } from "@lumoralingo/api";

export type ComicReaderMode = "paged" | "scroll";
export type ComicFitMode = "page" | "width";

export interface ComicPageShape {
  width?: number | null;
  height?: number | null;
}

export interface ComicPageMeasuredShape {
  width?: number | null;
  height?: number | null;
}

export const getComicSourceId = (itemId: string) => `comic:${itemId}:0`;

export const getComicReaderModeStorageKey = (itemId: string) =>
  `lumoralingo:comic-reader-mode:${itemId}`;

export const getBoundedComicPageIndex = (index: number, pageCount: number) => {
  if (!Number.isFinite(pageCount) || pageCount <= 0) return 0;
  if (!Number.isFinite(index)) return 0;
  return Math.max(0, Math.min(Math.floor(index), Math.floor(pageCount) - 1));
};

export const formatComicPageLabel = (index: number, pageCount: number) => {
  const total = Math.max(1, Math.floor(pageCount || 0));
  const current = getBoundedComicPageIndex(index, total) + 1;
  return `Page ${current}/${total}`;
};

export const getAdjacentComicPageIndexes = (index: number, pageCount: number) => {
  const current = getBoundedComicPageIndex(index, pageCount);
  return Array.from(
    new Set(
      [current - 1, current, current + 1].filter(
        (candidate) => candidate >= 0 && candidate < pageCount,
      ),
    ),
  );
};

export const getComicPageIndexFromProgressRatio = (
  ratio: number,
  pageCount: number,
) => {
  if (!Number.isFinite(pageCount) || pageCount <= 0) return 0;
  const clampedRatio = Number.isFinite(ratio)
    ? Math.max(0, Math.min(1, ratio))
    : 0;
  return getBoundedComicPageIndex(
    Math.round(clampedRatio * (Math.floor(pageCount) - 1)),
    pageCount,
  );
};

export const getAutoComicReaderMode = (
  pages: ComicPageShape[],
): ComicReaderMode => {
  if (pages.length < 4) return "paged";

  const ratios = pages
    .map((page) => {
      const width = Number(page.width || 0);
      const height = Number(page.height || 0);
      if (
        !Number.isFinite(width) ||
        !Number.isFinite(height) ||
        width <= 0 ||
        height <= 0
      ) {
        return null;
      }
      return height / width;
    })
    .filter((ratio): ratio is number => ratio !== null);

  if (ratios.length < Math.max(4, Math.ceil(pages.length * 0.6))) {
    return "paged";
  }

  const stackFriendlyCount = ratios.filter(
    (ratio) => (ratio >= 0.8 && ratio <= 1.25) || ratio >= 2.2,
  ).length;
  return stackFriendlyCount / ratios.length >= 0.65 ? "scroll" : "paged";
};

export const isComicReaderMode = (value: unknown): value is ComicReaderMode =>
  value === "paged" || value === "scroll";

export const getInitialComicReaderMode = ({
  pages,
  persistedMode,
}: {
  pages: ComicPageShape[];
  persistedMode?: unknown;
}): ComicReaderMode => {
  if (isComicReaderMode(persistedMode)) return persistedMode;
  return getAutoComicReaderMode(pages);
};

export const getComicPageIndexesToLoad = ({
  currentIndex,
  pageCount,
  radius = 4,
  before,
  after,
  retainBefore,
  retainAfter,
  alreadyLoadedIndexes = [],
}: {
  currentIndex: number;
  pageCount: number;
  radius?: number;
  before?: number;
  after?: number;
  retainBefore?: number;
  retainAfter?: number;
  alreadyLoadedIndexes?: number[];
}) => {
  if (!Number.isFinite(pageCount) || pageCount <= 0) return [];
  const boundedCurrent = getBoundedComicPageIndex(currentIndex, pageCount);
  const boundedBefore = Math.max(0, Math.floor(before ?? radius));
  const boundedAfter = Math.max(0, Math.floor(after ?? radius));
  const boundedRetainBefore = Math.max(
    boundedBefore,
    Math.floor(retainBefore ?? boundedBefore),
  );
  const boundedRetainAfter = Math.max(
    boundedAfter,
    Math.floor(retainAfter ?? boundedAfter),
  );
  const indexes = new Set<number>();

  const retainStart = Math.max(0, boundedCurrent - boundedRetainBefore);
  const retainEnd = Math.min(pageCount - 1, boundedCurrent + boundedRetainAfter);
  for (const index of alreadyLoadedIndexes) {
    const normalized = Math.floor(index);
    if (
      Number.isFinite(normalized) &&
      normalized >= retainStart &&
      normalized <= retainEnd
    ) {
      indexes.add(normalized);
    }
  }

  const start = Math.max(0, boundedCurrent - boundedBefore);
  const end = Math.min(pageCount - 1, boundedCurrent + boundedAfter);
  for (let index = start; index <= end; index += 1) {
    indexes.add(index);
  }

  return Array.from(indexes).sort((a, b) => a - b);
};

export const getComicProgressSaveDelay = (
  readerMode: ComicReaderMode,
  {
    pagedDelayMs = 900,
    scrollDelayMs = 2_400,
  }: { pagedDelayMs?: number; scrollDelayMs?: number } = {},
) => (readerMode === "scroll" ? scrollDelayMs : pagedDelayMs);

export const shouldFlushComicProgress = ({
  isHydrated,
  hasDirtyProgress,
}: {
  isHydrated: boolean;
  hasDirtyProgress: boolean;
}) => isHydrated && hasDirtyProgress;

export const buildComicProgressRequest = (
  sourceId: string,
  pageIndex: number,
): ContentProgressRequest => ({
  source_type: "comic",
  source_id: sourceId,
  anchor: { kind: "page", index: getBoundedComicPageIndex(pageIndex, pageIndex + 1) },
});

const getValidComicPageAspectRatio = (shape: ComicPageShape) => {
  const width = Number(shape.width || 0);
  const height = Number(shape.height || 0);
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }
  return width / height;
};

export const getComicPageAspectRatio = (
  page: ComicPageShape,
  measuredShape?: ComicPageMeasuredShape | null,
) =>
  getValidComicPageAspectRatio(page) ??
  (measuredShape ? getValidComicPageAspectRatio(measuredShape) : null) ??
  1;
