import { describe, expect, it } from "vitest";

import { buildSourceModes } from "./sourceModes";

describe("buildSourceModes", () => {
  it("does not offer EPUB study modes for failed source cards", () => {
    const modes = buildSourceModes({
      activeSource: {
        id: "epub:1:local-book-drm",
        sourceType: "epub",
        itemId: "local-book-drm",
        collectionId: "reading",
        title: "DRM Book",
        subtitle: "Local EPUB Library",
        summary: "AZW3 DRM blocked. Import a DRM-free EPUB instead.",
        stat: "DRM blocked",
        coverGlyph: "DR",
        coverTone: "nav-card-tone-0",
        isProblem: true,
      },
      epubDetails: {},
    });

    expect(modes).toEqual([]);
  });

  it("opens PDF source cards in the fixed-layout PDF reader", () => {
    const modes = buildSourceModes({
      activeSource: {
        id: "pdf:book-pdf:0",
        sourceType: "pdf",
        itemId: "book-pdf",
        collectionId: "reading",
        title: "Book PDF",
        subtitle: "Local PDF Library",
        summary: "A fixed-layout PDF",
        stat: "12 pages",
        coverGlyph: "BP",
        coverTone: "nav-card-tone-0",
      },
      epubDetails: {},
    });

    expect(modes).toEqual([
      expect.objectContaining({
        id: "pdf-reading",
        title: "PDF Reading",
        path: "/pdf/book-pdf",
      }),
    ]);
  });
});
