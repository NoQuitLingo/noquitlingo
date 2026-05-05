export const getComicSourceId = (itemId: string) => `comic:${itemId}:0`;

export type ComicReaderMode = "paged" | "scroll";

export interface ComicPageShape {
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

export const formatComicPageLabel = (index: number, pageCount: number) => {
  const total = Math.max(1, Math.floor(pageCount || 0));
  const current = getBoundedComicPageIndex(index, total) + 1;
  return `Page ${current}/${total}`;
};

export const getAdjacentComicPageIndexes = (index: number, pageCount: number) => {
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
      if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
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

  const containing = pages.find(
    (page) => focusY >= page.offsetTop && focusY < page.offsetTop + page.height,
  );
  if (containing) return containing.index;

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
