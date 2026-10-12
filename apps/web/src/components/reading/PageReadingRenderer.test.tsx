import { describe, expect, it } from "vitest";
import {
  getAdjacentPageAssetUrls,
  getTopPageIndexFromContainer,
} from "./PageReadingRenderer";

function fakeContainer(
  top: number,
  bottom: number,
  items: Array<{ index: number; top: number; bottom: number }>,
) {
  return {
    getBoundingClientRect: () => ({ top, bottom }),
    querySelectorAll: () =>
      items.map((item) => ({
        dataset: { pageIndex: String(item.index) },
        getBoundingClientRect: () => ({ top: item.top, bottom: item.bottom }),
      })),
  } as unknown as HTMLElement;
}

describe("PageReadingRenderer", () => {
  it("calculates adjacent image URLs for preloading", () => {
    const urls = getAdjacentPageAssetUrls(
      "epub:book:0",
      [
        { type: "image", image_path: "images/page-1.png" },
        { type: "image", image_path: "images/page-2.png" },
        { type: "image", image_path: "images/page-3.png" },
      ],
      1,
    );

    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain("source_id=epub%3Abook%3A0");
    expect(urls[0]).toContain("path=images%2Fpage-1.png");
    expect(urls[1]).toContain("path=images%2Fpage-3.png");
  });

  it("includes adjacent section image URLs in preload candidates", () => {
    const urls = getAdjacentPageAssetUrls(
      "epub:book:1",
      [
        { type: "image", image_path: "images/current-1.png" },
        { type: "image", image_path: "images/current-2.png" },
      ],
      1,
      {
        documentRevision: "a".repeat(64),
        previousSection: {
          sourceId: "epub:book:0",
          documentRevision: "b".repeat(64),
          blocks: [{ type: "image", image_path: "images/previous.png" }],
        },
        nextSection: {
          sourceId: "epub:book:2",
          documentRevision: "c".repeat(64),
          blocks: [{ type: "image", image_path: "images/next.png" }],
        },
      },
    );

    expect(
      urls.map((url) =>
        new URL(url, "https://app.test").searchParams.get("source_id"),
      ),
    ).toEqual(["epub:book:1", "epub:book:0", "epub:book:2"]);
    expect(
      urls.map((url) =>
        new URL(url, "https://app.test").searchParams.get("path"),
      ),
    ).toEqual([
      "images/current-1.png",
      "images/previous.png",
      "images/next.png",
    ]);
    expect(
      urls.map((url) =>
        new URL(url, "https://app.test").searchParams.get("document_revision"),
      ),
    ).toEqual(["a".repeat(64), "b".repeat(64), "c".repeat(64)]);
  });

  it("finds the first dense page anchor at or below the viewport top", () => {
    const container = fakeContainer(100, 500, [
      { index: 3, top: 80, bottom: 130 },
      { index: 4, top: 160, bottom: 260 },
    ]);

    expect(getTopPageIndexFromContainer(container)).toBe(4);
  });

  it("falls back to the last visible dense page anchor before the viewport top", () => {
    const container = fakeContainer(100, 500, [
      { index: 3, top: 40, bottom: 110 },
      { index: 4, top: 60, bottom: 120 },
    ]);

    expect(getTopPageIndexFromContainer(container)).toBe(4);
  });
});
