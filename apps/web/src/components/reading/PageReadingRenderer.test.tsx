import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";

import PageReadingRenderer, {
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
  it("renders ordered image pages with stable page metadata", () => {
    const html = renderToString(
      <PageReadingRenderer
        articleId="epub:book:0"
        title="Illustrated Chapter"
        filename="demo.epub"
        documentRevision={"a".repeat(64)}
        blocks={[
          { type: "heading", text: "Ignored heading" },
          {
            type: "image",
            block_id: "b4",
            anchor_id: "epub:book:0#b4",
            page_index: 4,
            image_width: 1200,
            image_height: 1800,
            image_path: "images/page 4.png",
            alt: "Page four",
            caption: "Caption four",
          },
        ]}
        onImageClick={() => {}}
      />,
    );

    expect(html).toContain('data-testid="page-reading-renderer"');
    expect(html).toContain('data-page-index="4"');
    expect(html).toContain('data-block-id="b4"');
    expect(html).toContain('data-anchor-id="epub:book:0#b4"');
    expect(html).toContain("source_id=epub%3Abook%3A0");
    expect(html).toContain("path=images%2Fpage%204.png");
    expect(html).toContain(`document_revision=${"a".repeat(64)}`);
    expect(html).toContain("Caption four");
  });

  it("shows a clear empty state when no image pages are available", () => {
    const html = renderToString(
      <PageReadingRenderer
        articleId="epub:book:0"
        title="Empty Chapter"
        blocks={[{ type: "heading", text: "Only text" }]}
        onImageClick={() => {}}
      />,
    );

    expect(html).toContain("No image pages available");
  });

  it("does not render the old top page controls", () => {
    const html = renderToString(
      <PageReadingRenderer
        articleId="epub:book:0"
        title="Illustrated Chapter"
        blocks={[
          { type: "image", image_path: "images/page-1.png", alt: "One" },
          { type: "image", image_path: "images/page-2.png", alt: "Two" },
        ]}
        initialPageIndex={1}
        onImageClick={() => {}}
      />,
    );

    expect(html).not.toContain('data-testid="page-reading-controls"');
    expect(html).not.toContain("Page 2 of 2");
    expect(html).not.toContain('aria-label="Previous page"');
    expect(html).not.toContain('aria-label="Next page"');
    expect(html).not.toContain('aria-label="Jump to page"');
  });

  it("renders bottom continuation links for adjacent TOC sections", () => {
    const html = renderToString(
      <PageReadingRenderer
        articleId="epub:book:1"
        title="Illustrated Chapter"
        blocks={[
          { type: "image", image_path: "images/page-1.png", alt: "One" },
        ]}
        previousSection={{ title: "Previous Chapter", sourceId: "epub:book:0" }}
        nextSection={{ title: "Next Chapter", sourceId: "epub:book:2" }}
        onNavigateToSection={() => {}}
        onImageClick={() => {}}
      />,
    );

    expect(html).toContain('data-testid="page-reading-continuation"');
    expect(html).toContain("Previous section");
    expect(html).toContain("Previous Chapter");
    expect(html).toContain("Keep scrolling to continue");
    expect(html).toContain("Next Chapter");
  });

  it("renders multiple loaded image sections in one reader surface", () => {
    const html = renderToString(
      <PageReadingRenderer
        articleId="epub:book:1"
        title="Current Chapter"
        blocks={[]}
        sections={[
          {
            sourceId: "epub:book:1",
            title: "Current Chapter",
            filename: "demo.epub",
            blocks: [
              {
                type: "image",
                image_path: "images/current.png",
                alt: "Current",
              },
            ],
          },
          {
            sourceId: "epub:book:2",
            title: "Next Chapter",
            filename: "demo.epub",
            blocks: [
              { type: "image", image_path: "images/next.png", alt: "Next" },
            ],
          },
        ]}
        onImageClick={() => {}}
      />,
    );

    expect(html).toContain("Current Chapter");
    expect(html).toContain("Next Chapter");
    expect(html).toContain("source_id=epub%3Abook%3A1");
    expect(html).toContain("source_id=epub%3Abook%3A2");
    expect(html).toContain("path=images%2Fcurrent.png");
    expect(html).toContain("path=images%2Fnext.png");
  });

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
