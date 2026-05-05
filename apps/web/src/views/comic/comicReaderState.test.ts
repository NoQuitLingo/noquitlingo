import { describe, expect, it } from "vitest";

import {
  formatComicPageLabel,
  getAdjacentComicPageIndexes,
  getAutoComicReaderMode,
  getBoundedComicPageIndex,
  getComicPageIndexFromScrollPosition,
  getComicSourceId,
} from "./comicReaderState";

describe("comicReaderState", () => {
  it("builds canonical comic source ids from catalog item ids", () => {
    expect(getComicSourceId("sample-id")).toBe("comic:sample-id:0");
  });

  it("bounds page indexes to available page range", () => {
    expect(getBoundedComicPageIndex(-4, 10)).toBe(0);
    expect(getBoundedComicPageIndex(4.8, 10)).toBe(4);
    expect(getBoundedComicPageIndex(15, 10)).toBe(9);
    expect(getBoundedComicPageIndex(3, 0)).toBe(0);
  });

  it("formats native page progress labels", () => {
    expect(formatComicPageLabel(11, 184)).toBe("Page 12/184");
    expect(formatComicPageLabel(0, 0)).toBe("Page 1/1");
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
});
