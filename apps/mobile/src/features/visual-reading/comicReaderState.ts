import type {
  ContentOcrResult,
  ContentProgressRequest,
} from "@noquitlingo/api";
import {
  normalizeVisualPages,
  splitVisualTextSegments,
  type VisualPageBundleLike,
} from "@noquitlingo/shared";

export { buildVisualReadingActivityRequest } from "@noquitlingo/shared";

export const normalizeComicPages = <T extends VisualPageBundleLike>(
  bundle: T,
) => normalizeVisualPages(bundle);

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

export interface ComicOcrOverlayRegion {
  id: string;
  text: string;
  bbox: ComicOcrBBox;
  confidence?: number | null;
  geometryQuality?: string | null;
  geometrySource?: string | null;
}

export interface ComicOcrOverlayResult {
  sourceId: string;
  pageIndex: number;
  imageWidth: number;
  imageHeight: number;
  coordinateSpace: string;
  coordinateUnit: string;
  geometryBackprojected: boolean;
  regions: ComicOcrOverlayRegion[];
}

const OCR_TRAILING_HASH_ARTIFACT_PATTERN = /\s*#{3,}\s*$/;
const OCR_WHITESPACE_PATTERN = /\s+/g;

export const normalizeComicOcrDisplayText = (text: string) =>
  text
    .replace(OCR_TRAILING_HASH_ARTIFACT_PATTERN, "")
    .replace(OCR_WHITESPACE_PATTERN, " ")
    .trim();

export const getComicOcrTokens = (text: string) =>
  splitVisualTextSegments(text).flatMap((segment) =>
    segment.token ? [segment.token] : [],
  );

export const mapContentOcrResultToComicOverlay = (
  result?: ContentOcrResult | null,
): ComicOcrOverlayResult | null => {
  if (!result || result.status !== "ready") return null;

  const regions = (result.regions ?? [])
    .filter((region) => region.bbox && region.text.trim())
    .map((region) => ({
      id: region.id,
      text: region.text,
      bbox: {
        x: region.bbox?.x ?? 0,
        y: region.bbox?.y ?? 0,
        width: region.bbox?.width ?? 0,
        height: region.bbox?.height ?? 0,
      },
      confidence: region.confidence ?? region.recognition_confidence ?? null,
      geometryQuality: region.geometry_quality,
      geometrySource: region.geometry_source,
    }))
    .filter((region) => region.bbox.width > 0 && region.bbox.height > 0);

  if (regions.length === 0) return null;

  const pageIndex =
    typeof result.target.index === "number" &&
    Number.isFinite(result.target.index)
      ? result.target.index
      : Number.parseInt(result.target.id, 10);
  if (!Number.isFinite(pageIndex) || pageIndex < 0) return null;

  return {
    sourceId: result.source_id,
    pageIndex,
    imageWidth: result.image_width,
    imageHeight: result.image_height,
    coordinateSpace: result.coordinate_space,
    coordinateUnit: result.coordinate_unit,
    geometryBackprojected: result.geometry_backprojected,
    regions,
  };
};

export const getComicSourceId = (itemId: string) => `comic:${itemId}:0`;

export const getPdfSourceId = (itemId: string) => `pdf:${itemId}:0`;

export const getComicReaderModeStorageKey = (itemId: string) =>
  `noquitlingo:comic-reader-mode:${itemId}`;

export const getPdfReaderModeStorageKey = (itemId: string) =>
  `noquitlingo:pdf-reader-mode:${itemId}`;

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

export const buildComicProgressRequest = (
  sourceId: string,
  pageIndex: number,
  documentRevision?: string,
): ContentProgressRequest => ({
  source_type: "comic",
  source_id: sourceId,
  document_revision: documentRevision,
  anchor: {
    kind: "page",
    index: getBoundedComicPageIndex(pageIndex, pageIndex + 1),
  },
});

export const buildPdfProgressRequest = (
  sourceId: string,
  pageIndex: number,
  documentRevision?: string,
): ContentProgressRequest => ({
  source_type: "pdf",
  source_id: sourceId,
  document_revision: documentRevision,
  anchor: {
    kind: "page",
    index: getBoundedComicPageIndex(pageIndex, pageIndex + 1),
  },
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
