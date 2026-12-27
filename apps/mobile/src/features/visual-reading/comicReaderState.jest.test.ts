import {
  buildComicProgressRequest,
  buildVisualReadingActivityRequest,
  buildPdfProgressRequest,
  getComicPagePosition,
  getAdjacentComicPageIndexes,
  getBoundedComicPageIndex,
  getComicPageIndexFromProgressRatio,
  getComicPageIndexesToLoad,
  getComicPageAspectRatio,
  getComicProgressSaveDelay,
  getComicReaderModeStorageKey,
  getComicSourceId,
  getPdfReaderModeStorageKey,
  getPdfSourceId,
  getInitialComicReaderMode,
  normalizeComicPages,
  shouldFlushComicProgress,
} from "./comicReaderState";

describe("mobile comic reader state under Jest", () => {
  it("uses the backend comic source id contract", () => {
    expect(getComicSourceId("comic-id")).toBe("comic:comic-id:0");
    expect(buildComicProgressRequest("comic:comic-id:0", 12)).toEqual({
      source_type: "comic",
      source_id: "comic:comic-id:0",
      anchor: { kind: "page", index: 12 },
    });
  });

  it("builds the retained Comic reading-activity contract", () => {
    expect(
      buildVisualReadingActivityRequest({
        sourceType: "comic",
        sourceId: "comic:comic-id:0",
        localDate: "2026-04-30",
        activeSecondsDelta: 30,
      }),
    ).toEqual({
      source_type: "comic",
      source_id: "comic:comic-id:0",
      mode: "reading",
      local_date: "2026-04-30",
      active_seconds_delta: 30,
    });
  });

  it("uses canonical page refs ahead of Comic compatibility blocks", () => {
    expect(
      normalizeComicPages({
        id: "comic:comic-id:0",
        source_type: "comic",
        title: "Comic",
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

  it("uses the backend PDF source id and page progress contract", () => {
    expect(getPdfSourceId("pdf-id")).toBe("pdf:pdf-id:0");
    expect(getPdfReaderModeStorageKey("pdf-id")).toBe(
      "noquitlingo:pdf-reader-mode:pdf-id",
    );
    const documentRevision = `sha256:${"a".repeat(64)}`;
    expect(
      buildPdfProgressRequest("pdf:pdf-id:0", 5, documentRevision),
    ).toEqual({
      source_type: "pdf",
      source_id: "pdf:pdf-id:0",
      document_revision: documentRevision,
      anchor: { kind: "page", index: 5 },
    });
  });

  it("clamps page indexes and formats Web-matching page labels", () => {
    expect(getBoundedComicPageIndex(99, 4)).toBe(3);
    expect(getBoundedComicPageIndex(-1, 4)).toBe(0);
    expect(getComicPagePosition(3, 4)).toEqual({ current: 4, total: 4 });
  });

  it("keeps a small adjacent preload window for paged reading", () => {
    expect(getAdjacentComicPageIndexes(2, 5)).toEqual([1, 2, 3]);
    expect(getAdjacentComicPageIndexes(0, 5)).toEqual([0, 1]);
  });

  it("maps pressed progress ratios to bounded page indexes", () => {
    expect(getComicPageIndexFromProgressRatio(0, 10)).toBe(0);
    expect(getComicPageIndexFromProgressRatio(0.5, 10)).toBe(5);
    expect(getComicPageIndexFromProgressRatio(1, 10)).toBe(9);
    expect(getComicPageIndexFromProgressRatio(-0.4, 10)).toBe(0);
    expect(getComicPageIndexFromProgressRatio(1.4, 10)).toBe(9);
    expect(getComicPageIndexFromProgressRatio(Number.NaN, 10)).toBe(0);
    expect(getComicPageIndexFromProgressRatio(0.5, 0)).toBe(0);
  });

  it("derives a bounded scroll image window without preloading the whole archive", () => {
    expect(
      getComicPageIndexesToLoad({
        currentIndex: 50,
        pageCount: 200,
        before: 6,
        after: 14,
      }),
    ).toEqual(Array.from({ length: 21 }, (_, index) => index + 44));
  });

  it("restores persisted reader mode before automatic mode detection", () => {
    const squarePages = Array.from({ length: 5 }, () => ({
      width: 100,
      height: 100,
    }));
    expect(
      getInitialComicReaderMode({ pages: squarePages, persistedMode: "paged" }),
    ).toBe("paged");
    expect(getInitialComicReaderMode({ pages: squarePages })).toBe("scroll");
    expect(getComicReaderModeStorageKey("comic-id")).toBe(
      "noquitlingo:comic-reader-mode:comic-id",
    );
  });

  it("does not flush progress before hydration or without dirty progress", () => {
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

  it("uses a longer progress delay for scroll mode", () => {
    expect(getComicProgressSaveDelay("paged")).toBeLessThan(
      getComicProgressSaveDelay("scroll"),
    );
  });

  it("uses measured natural image dimensions when comic page metadata is missing", () => {
    expect(
      getComicPageAspectRatio(
        { width: null, height: null },
        { width: 960, height: 1440 },
      ),
    ).toBe(960 / 1440);
  });
});
