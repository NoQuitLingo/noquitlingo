import {
  normalizeVisualPages,
  type VisualPageBundleLike,
} from "@lumoralingo/shared";

export const normalizeComicPages = <T extends VisualPageBundleLike>(
  bundle: T,
) => normalizeVisualPages(bundle);

export const getComicSourceId = (itemId: string) => `comic:${itemId}:0`;

export type ComicReaderMode = "paged" | "scroll";

export const COMIC_READER_ROOT_CLASS =
  "h-safe-viewport-titlebar overflow-hidden bg-surface-canvas text-text-primary flex flex-col";

export const COMIC_SCROLL_IMAGE_FILL_CLASS =
  "absolute inset-0 block h-full w-full select-none bg-surface-canvas object-fill align-top transition-opacity duration-200";

export const COMIC_SCROLL_IMAGE_PLACEHOLDER_CLASS =
  "absolute inset-0 animate-pulse bg-surface-raised transition-opacity duration-200";

export interface ComicPageShape {
  width?: number | null;
  height?: number | null;
}

export interface ComicPageMeasuredShape {
  width?: number | null;
  height?: number | null;
}

export interface ComicScrollPageMetric {
  index: number;
  offsetTop: number;
  height: number;
}

export const getBoundedComicPageIndex = (index: number, pageCount: number) => {
  if (!Number.isFinite(pageCount) || pageCount <= 0) return 0;
  if (!Number.isFinite(index)) return 0;
  return Math.max(0, Math.min(Math.floor(index), Math.floor(pageCount) - 1));
};

export const getComicPagePosition = (index: number, pageCount: number) => {
  const total = Math.max(1, Math.floor(pageCount || 0));
  return {
    current: getBoundedComicPageIndex(index, total) + 1,
    total,
  };
};

export const getAdjacentComicPageIndexes = (
  index: number,
  pageCount: number,
) => {
  const current = getBoundedComicPageIndex(index, pageCount);
  const indexes = [current - 1, current, current + 1].filter(
    (candidate) => candidate >= 0 && candidate < pageCount,
  );
  return Array.from(new Set(indexes));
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

export const getComicPageIndexFromScrollPosition = ({
  scrollTop,
  viewportHeight,
  pages,
  fallbackIndex = 0,
}: {
  scrollTop: number;
  viewportHeight: number;
  pages: ComicScrollPageMetric[];
  fallbackIndex?: number;
}) => {
  if (!pages.length) return fallbackIndex;
  const focusY = scrollTop + Math.max(0, viewportHeight) * 0.45;

  let low = 0;
  let high = pages.length - 1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const page = pages[middle];
    if (focusY < page.offsetTop) {
      high = middle - 1;
    } else if (focusY >= page.offsetTop + page.height) {
      low = middle + 1;
    } else {
      return page.index;
    }
  }

  let nearest = pages[0];
  let nearestDistance = Math.abs(
    nearest.offsetTop + nearest.height / 2 - focusY,
  );
  for (const page of pages.slice(1)) {
    const distance = Math.abs(page.offsetTop + page.height / 2 - focusY);
    if (distance < nearestDistance) {
      nearest = page;
      nearestDistance = distance;
    }
  }
  return nearest.index;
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

export const getComicScrollTargetTop = ({
  pageIndex,
  pageCount,
  pages,
  fallbackOffsetTop = 0,
}: {
  pageIndex: number;
  pageCount: number;
  pages: ComicScrollPageMetric[];
  fallbackOffsetTop?: number;
}) => {
  const boundedIndex = getBoundedComicPageIndex(pageIndex, pageCount);
  return (
    pages.find((page) => page.index === boundedIndex)?.offsetTop ??
    fallbackOffsetTop
  );
};

export const getComicReaderModeStorageKey = (itemId: string) =>
  `lumoralingo:comic-reader-mode:${itemId}`;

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
  const retainEnd = Math.min(
    pageCount - 1,
    boundedCurrent + boundedRetainAfter,
  );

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

export const shouldRefreshComicScrollLoadWindow = ({
  currentIndex,
  pageCount,
  loadedIndexes,
  refreshBefore,
  refreshAfter,
}: {
  currentIndex: number;
  pageCount: number;
  loadedIndexes: number[];
  refreshBefore: number;
  refreshAfter: number;
}) => {
  if (!Number.isFinite(pageCount) || pageCount <= 0) return false;
  const boundedCurrent = getBoundedComicPageIndex(currentIndex, pageCount);
  const normalizedLoadedIndexes = loadedIndexes
    .map((index) => Math.floor(index))
    .filter(
      (index) => Number.isFinite(index) && index >= 0 && index < pageCount,
    )
    .sort((a, b) => a - b);

  if (!normalizedLoadedIndexes.length) return true;
  if (!normalizedLoadedIndexes.includes(boundedCurrent)) return true;

  const firstLoaded = normalizedLoadedIndexes[0];
  const lastLoaded =
    normalizedLoadedIndexes[normalizedLoadedIndexes.length - 1];
  return (
    boundedCurrent - firstLoaded <= Math.max(0, Math.floor(refreshBefore)) ||
    lastLoaded - boundedCurrent <= Math.max(0, Math.floor(refreshAfter))
  );
};

export const getComicProgressSaveDelay = (
  readerMode: ComicReaderMode,
  {
    pagedDelayMs = 900,
    scrollDelayMs = 2_400,
  }: { pagedDelayMs?: number; scrollDelayMs?: number } = {},
) => (readerMode === "scroll" ? scrollDelayMs : pagedDelayMs);

const formatComicPageAspectRatio = (shape: ComicPageShape) => {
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
  return `${Math.floor(width)} / ${Math.floor(height)}`;
};

export const getComicPageAspectRatio = (
  page: ComicPageShape,
  measuredShape?: ComicPageMeasuredShape | null,
) =>
  formatComicPageAspectRatio(page) ??
  (measuredShape ? formatComicPageAspectRatio(measuredShape) : null) ??
  "1 / 1";

export const shouldFlushComicProgress = ({
  isHydrated,
  hasDirtyProgress,
}: {
  isHydrated: boolean;
  hasDirtyProgress: boolean;
}) => isHydrated && hasDirtyProgress;

export interface ComicOcrBBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ComicOcrRenderedRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export const getComicOcrOverlayRect = ({
  bbox,
  imageWidth,
  imageHeight,
  renderedWidth,
  renderedHeight,
  offsetX = 0,
  offsetY = 0,
}: {
  bbox: ComicOcrBBox;
  imageWidth: number;
  imageHeight: number;
  renderedWidth: number;
  renderedHeight: number;
  offsetX?: number;
  offsetY?: number;
}): ComicOcrRenderedRect | null => {
  if (
    !Number.isFinite(imageWidth) ||
    !Number.isFinite(imageHeight) ||
    !Number.isFinite(renderedWidth) ||
    !Number.isFinite(renderedHeight) ||
    imageWidth <= 0 ||
    imageHeight <= 0 ||
    renderedWidth <= 0 ||
    renderedHeight <= 0 ||
    bbox.width <= 0 ||
    bbox.height <= 0
  ) {
    return null;
  }

  const left = Math.max(0, Math.min(imageWidth, bbox.x));
  const top = Math.max(0, Math.min(imageHeight, bbox.y));
  const right = Math.max(0, Math.min(imageWidth, bbox.x + bbox.width));
  const bottom = Math.max(0, Math.min(imageHeight, bbox.y + bbox.height));
  if (right <= left || bottom <= top) return null;

  const scaleX = renderedWidth / imageWidth;
  const scaleY = renderedHeight / imageHeight;
  return {
    left: offsetX + left * scaleX,
    top: offsetY + top * scaleY,
    width: (right - left) * scaleX,
    height: (bottom - top) * scaleY,
  };
};

export const isComicOcrGeometryInteractive = ({
  coordinateSpace,
  coordinateUnit,
  geometryBackprojected,
  imageWidth,
  imageHeight,
  pageWidth,
  pageHeight,
  tolerance = 2,
}: {
  coordinateSpace?: string | null;
  coordinateUnit?: string | null;
  geometryBackprojected?: boolean | null;
  imageWidth?: number | null;
  imageHeight?: number | null;
  pageWidth?: number | null;
  pageHeight?: number | null;
  tolerance?: number;
}) => {
  if (
    coordinateSpace !== "original_image_pixels" ||
    coordinateUnit !== "pixel" ||
    geometryBackprojected !== true ||
    !Number.isFinite(imageWidth) ||
    !Number.isFinite(imageHeight) ||
    Number(imageWidth) <= 0 ||
    Number(imageHeight) <= 0
  ) {
    return false;
  }

  if (
    Number.isFinite(pageWidth) &&
    Math.abs(Number(pageWidth) - Number(imageWidth)) > tolerance
  ) {
    return false;
  }
  if (
    Number.isFinite(pageHeight) &&
    Math.abs(Number(pageHeight) - Number(imageHeight)) > tolerance
  ) {
    return false;
  }
  return true;
};
