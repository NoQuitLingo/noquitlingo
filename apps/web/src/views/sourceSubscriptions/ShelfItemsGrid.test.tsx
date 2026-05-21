import { describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import type { SourceShelfItem } from "@lumoralingo/api";

import ShelfItemsGrid from "./ShelfItemsGrid";

const makeShelfItem = (id: number, title: string): SourceShelfItem =>
  ({
    item_db_id: id,
    title,
    cover_url: `https://example.com/${id}.jpg`,
    updated_at: "2026-01-01T00:00:00Z",
    published_at: null,
    mode_capabilities: {
      reading: "native",
    },
    resources: {
      native: [],
    },
  }) as unknown as SourceShelfItem;

const makeShelfItemWithStructuredCover = (id: number): SourceShelfItem =>
  ({
    ...makeShelfItem(id, "Structured Cover"),
    cover_url: "https://example.com/original.jpg",
    cover: {
      thumbnail_url: "https://example.com/thumb.webp",
      image_url: "https://example.com/original.jpg",
      version: "v1",
    },
  }) as unknown as SourceShelfItem;

const renderGrid = (shelfItems: SourceShelfItem[]) =>
  renderToString(
    <ShelfItemsGrid
      shelfItems={shelfItems}
      activeSourceType={undefined}
      downloadByItemId={new Map()}
      startingDownloadItemIds={new Set()}
      openDownloadMenuItemId={null}
      onDownload={vi.fn()}
      onToggleDownloadMenu={vi.fn()}
      onCloseDownloadMenu={vi.fn()}
      onVerifyDownload={vi.fn()}
      onDeleteDownload={vi.fn()}
      onOpen={vi.fn()}
    />,
  );

describe("ShelfItemsGrid", () => {
  it("prioritizes only the first shelf cover and lazy-loads the rest", () => {
    const html = renderGrid([
      makeShelfItem(1, "First Book"),
      makeShelfItem(2, "Second Book"),
    ]);

    expect(html).toMatch(
      /<img[^>]+src="https:\/\/example\.com\/1\.jpg"[^>]+loading="eager"[^>]+fetchPriority="high"/,
    );
    expect(html).toMatch(
      /<img[^>]+src="https:\/\/example\.com\/2\.jpg"[^>]+loading="lazy"[^>]+decoding="async"/,
    );
  });

  it("uses structured thumbnail covers before legacy cover urls", () => {
    const html = renderGrid([makeShelfItemWithStructuredCover(1)]);

    expect(html).toContain('src="https://example.com/thumb.webp"');
    expect(html).not.toContain('src="https://example.com/original.jpg"');
  });

  it("uses flat thumbnail covers before legacy cover urls", () => {
    const html = renderGrid([
      {
        ...makeShelfItem(1, "Flat Thumb"),
        cover_url: "https://example.com/original.jpg",
        thumbnail_url: "https://example.com/flat-thumb.webp",
      } as unknown as SourceShelfItem,
    ]);

    expect(html).toContain('src="https://example.com/flat-thumb.webp"');
    expect(html).not.toContain('src="https://example.com/original.jpg"');
  });

  it("falls back to legacy cover urls when structured thumbnail is empty", () => {
    const html = renderGrid([
      {
        ...makeShelfItem(1, "Empty Structured Thumb"),
        cover_url: "https://example.com/original.jpg",
        cover: { thumbnail_url: "   " },
      } as unknown as SourceShelfItem,
    ]);

    expect(html).toContain('src="https://example.com/original.jpg"');
  });

  it("renders fallback artwork instead of a broken image when cover candidates are blank", () => {
    const html = renderGrid([
      {
        ...makeShelfItem(1, "Blank Cover"),
        cover_url: "  ",
        thumbnail_url: "\t",
        cover: { thumbnail_url: "" },
      } as unknown as SourceShelfItem,
    ]);

    expect(html).not.toContain("<img");
    expect(html).toContain("Blank Cover");
  });
});
