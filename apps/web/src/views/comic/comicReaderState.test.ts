import { describe, expect, it } from "vitest";

import {
  COMIC_READER_ROOT_CLASS,
  COMIC_SCROLL_IMAGE_FILL_CLASS,
  getComicPagePosition,
  getAdjacentComicPageIndexes,
  getAutoComicReaderMode,
  getBoundedComicPageIndex,
  getComicPageAspectRatio,
  getComicPageIndexFromProgressRatio,
  getComicPageIndexFromScrollPosition,
  getComicPageIndexesToLoad,
  getComicProgressSaveDelay,
  getComicOcrOverlayRect,
  isComicOcrGeometryInteractive,
  getComicSourceId,
  getComicScrollTargetTop,
  getInitialComicReaderMode,
  normalizeComicPages,
  shouldRefreshComicScrollLoadWindow,
  shouldFlushComicProgress,
} from "./comicReaderState";

describe("comicReaderState", () => {
  it("builds canonical comic source ids from catalog item ids", () => {
    expect(getComicSourceId("sample-id")).toBe("comic:sample-id:0");
  });

  it("uses canonical page refs ahead of Comic compatibility blocks", () => {
    expect(
      normalizeComicPages({
        id: "comic:sample-id:0",
        source_type: "comic",
        title: "Sample",
        metadata: {
          page_refs: [
            {
              index: 0,
              asset_path: "canonical/pages/0",
              width: 1200,
              height: 1800,
            },
          ],
        },
        blocks: [
          {
            type: "image",
            page_index: 0,
            image_path: "compatibility/pages/0",
            image_width: 600,
            image_height: 900,
          },
        ],
      }),
    ).toEqual([
      {
        index: 0,
        assetPath: "canonical/pages/0",
        width: 1200,
        height: 1800,
        alt: null,
      },
    ]);
  });

  it("bounds page indexes to available page range", () => {
    expect(getBoundedComicPageIndex(-4, 10)).toBe(0);
    expect(getBoundedComicPageIndex(4.8, 10)).toBe(4);
    expect(getBoundedComicPageIndex(15, 10)).toBe(9);
    expect(getBoundedComicPageIndex(3, 0)).toBe(0);
  });

  it("returns bounded page progress positions", () => {
    expect(getComicPagePosition(11, 184)).toEqual({
      current: 12,
      total: 184,
    });
    expect(getComicPagePosition(0, 0)).toEqual({ current: 1, total: 1 });
  });

  it("preloads only previous current and next pages", () => {
    expect(getAdjacentComicPageIndexes(0, 4)).toEqual([0, 1]);
    expect(getAdjacentComicPageIndexes(2, 4)).toEqual([1, 2, 3]);
    expect(getAdjacentComicPageIndexes(3, 4)).toEqual([2, 3]);
  });

  it("auto-selects scroll mode for square panel comics", () => {
    expect(
      getAutoComicReaderMode([
        { width: 1000, height: 980 },
        { width: 1000, height: 1010 },
        { width: 1000, height: 1000 },
        { width: 1000, height: 960 },
      ]),
    ).toBe("scroll");
  });

  it("keeps ordinary portrait pages in paged mode", () => {
    expect(
      getAutoComicReaderMode([
        { width: 900, height: 1400 },
        { width: 900, height: 1410 },
        { width: 900, height: 1390 },
        { width: 900, height: 1420 },
      ]),
    ).toBe("paged");
  });

  it("restores a persisted scroll reader mode over automatic page detection", () => {
    expect(
      getInitialComicReaderMode({
        pages: [
          { width: 900, height: 1400 },
          { width: 900, height: 1410 },
          { width: 900, height: 1390 },
          { width: 900, height: 1420 },
        ],
        persistedMode: "scroll",
      }),
    ).toBe("scroll");
  });

  it("falls back to automatic reader mode when persisted mode is invalid", () => {
    expect(
      getInitialComicReaderMode({
        pages: [
          { width: 1000, height: 980 },
          { width: 1000, height: 1010 },
          { width: 1000, height: 1000 },
          { width: 1000, height: 960 },
        ],
        persistedMode: "panel",
      }),
    ).toBe("scroll");
  });

  it("tracks the page nearest the scroll viewport focus line", () => {
    expect(
      getComicPageIndexFromScrollPosition({
        scrollTop: 460,
        viewportHeight: 600,
        pages: [
          { index: 0, offsetTop: 0, height: 500 },
          { index: 1, offsetTop: 500, height: 500 },
          { index: 2, offsetTop: 1000, height: 500 },
        ],
        fallbackIndex: 0,
      }),
    ).toBe(1);
  });

  it("maps clicked progress ratios to bounded page indexes", () => {
    expect(getComicPageIndexFromProgressRatio(0, 10)).toBe(0);
    expect(getComicPageIndexFromProgressRatio(0.5, 10)).toBe(5);
    expect(getComicPageIndexFromProgressRatio(1, 10)).toBe(9);
    expect(getComicPageIndexFromProgressRatio(-0.4, 10)).toBe(0);
    expect(getComicPageIndexFromProgressRatio(1.4, 10)).toBe(9);
    expect(getComicPageIndexFromProgressRatio(Number.NaN, 10)).toBe(0);
    expect(getComicPageIndexFromProgressRatio(0.5, 0)).toBe(0);
  });

  it("loads more upcoming scroll images than previous images", () => {
    expect(
      getComicPageIndexesToLoad({
        currentIndex: 20,
        pageCount: 120,
        before: 2,
        after: 5,
      }),
    ).toEqual([18, 19, 20, 21, 22, 23, 24, 25]);
  });

  it("unloads already loaded scroll images that are far from the current page", () => {
    expect(
      getComicPageIndexesToLoad({
        currentIndex: 20,
        pageCount: 120,
        before: 2,
        after: 5,
        retainBefore: 4,
        retainAfter: 8,
        alreadyLoadedIndexes: [0, 15, 18, 27, 60],
      }),
    ).toEqual([18, 19, 20, 21, 22, 23, 24, 25, 27]);
  });

  it("keeps the current scroll image window while the reader remains away from its edges", () => {
    expect(
      shouldRefreshComicScrollLoadWindow({
        currentIndex: 20,
        pageCount: 120,
        loadedIndexes: [
          14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30,
          31, 32, 33, 34,
        ],
        refreshBefore: 3,
        refreshAfter: 7,
      }),
    ).toBe(false);
  });

  it("refreshes the current scroll image window near edges or unloaded pages", () => {
    const loadedIndexes = [
      14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27,
    ];
    expect(
      shouldRefreshComicScrollLoadWindow({
        currentIndex: 25,
        pageCount: 120,
        loadedIndexes,
        refreshBefore: 3,
        refreshAfter: 7,
      }),
    ).toBe(true);
    expect(
      shouldRefreshComicScrollLoadWindow({
        currentIndex: 60,
        pageCount: 120,
        loadedIndexes,
        refreshBefore: 3,
        refreshAfter: 7,
      }),
    ).toBe(true);
  });

  it("uses a longer save delay while scrolling to keep network work out of the scroll path", () => {
    const pagedDelay = getComicProgressSaveDelay("paged");
    const scrollDelay = getComicProgressSaveDelay("scroll");
    expect(scrollDelay).toBeGreaterThan(pagedDelay);
  });

  it("uses stable aspect ratios for unloaded scroll placeholders", () => {
    expect(getComicPageAspectRatio({ width: 900, height: 1200 })).toBe(
      "900 / 1200",
    );
    expect(getComicPageAspectRatio({ width: null, height: null })).toBe(
      "1 / 1",
    );
  });

  it("uses measured natural image dimensions when comic page metadata is missing", () => {
    expect(
      getComicPageAspectRatio(
        { width: null, height: null },
        { width: 960, height: 1440 },
      ),
    ).toBe("960 / 1440");
  });

  it("fills scroll page boxes with loaded images", () => {
    expect(COMIC_SCROLL_IMAGE_FILL_CLASS).toContain("h-full");
    expect(COMIC_SCROLL_IMAGE_FILL_CLASS).toContain("w-full");
    expect(COMIC_SCROLL_IMAGE_FILL_CLASS).toContain("object-fill");
    expect(COMIC_SCROLL_IMAGE_FILL_CLASS).not.toContain("h-auto");
  });

  it("uses titlebar-aware reader height for desktop shell pages", () => {
    expect(COMIC_READER_ROOT_CLASS).toContain("h-safe-viewport-titlebar");
    expect(COMIC_READER_ROOT_CLASS).not.toContain("h-safe-viewport ");
  });

  it("finds scroll targets within the scroll container without document scrolling", () => {
    const metrics = [
      { index: 0, offsetTop: 0, height: 500 },
      { index: 1, offsetTop: 500, height: 500 },
      { index: 2, offsetTop: 1000, height: 500 },
    ];

    expect(
      getComicScrollTargetTop({
        pageIndex: 2,
        pageCount: 3,
        pages: metrics,
        fallbackOffsetTop: 42,
      }),
    ).toBe(1000);
    expect(
      getComicScrollTargetTop({
        pageIndex: 99,
        pageCount: 3,
        pages: metrics,
        fallbackOffsetTop: 42,
      }),
    ).toBe(1000);
  });

  it("does not flush comic progress before hydration or without dirty progress", () => {
    expect(
      shouldFlushComicProgress({ isHydrated: false, hasDirtyProgress: true }),
    ).toBe(false);
    expect(
      shouldFlushComicProgress({ isHydrated: true, hasDirtyProgress: false }),
    ).toBe(false);
    expect(
      shouldFlushComicProgress({ isHydrated: true, hasDirtyProgress: true }),
    ).toBe(true);
  });

  it("maps OCR original-image pixel boxes into rendered image coordinates", () => {
    expect(
      getComicOcrOverlayRect({
        bbox: { x: 100, y: 200, width: 300, height: 100 },
        imageWidth: 1000,
        imageHeight: 2000,
        renderedWidth: 500,
        renderedHeight: 1000,
      }),
    ).toEqual({ left: 50, top: 100, width: 150, height: 50 });
  });

  it("clips OCR rendered boxes to the visible rendered image", () => {
    expect(
      getComicOcrOverlayRect({
        bbox: { x: 900, y: 1900, width: 200, height: 200 },
        imageWidth: 1000,
        imageHeight: 2000,
        renderedWidth: 500,
        renderedHeight: 1000,
      }),
    ).toEqual({ left: 450, top: 950, width: 50, height: 50 });
  });

  it("rejects untrusted OCR geometry for positioned comic overlays", () => {
    expect(
      isComicOcrGeometryInteractive({
        coordinateSpace: "original_image_pixels",
        coordinateUnit: "pixel",
        geometryBackprojected: true,
        imageWidth: 1200,
        imageHeight: 1800,
        pageWidth: 1200,
        pageHeight: 1800,
      }),
    ).toBe(true);

    expect(
      isComicOcrGeometryInteractive({
        coordinateSpace: "unknown",
        coordinateUnit: "unknown",
        geometryBackprojected: false,
        imageWidth: 1200,
        imageHeight: 1800,
        pageWidth: 1200,
        pageHeight: 1800,
      }),
    ).toBe(false);

    expect(
      isComicOcrGeometryInteractive({
        coordinateSpace: "original_image_pixels",
        coordinateUnit: "pixel",
        geometryBackprojected: true,
        imageWidth: 1200,
        imageHeight: 1800,
        pageWidth: 900,
        pageHeight: 1800,
      }),
    ).toBe(false);
  });
});
