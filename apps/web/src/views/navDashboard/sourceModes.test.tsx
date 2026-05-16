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
        summary: "AZW3 conversion failed. Import a DRM-free EPUB instead.",
        stat: "Conversion failed",
        coverGlyph: "DR",
        coverTone: "nav-card-tone-0",
        isProblem: true,
      },
      epubDetails: {},
    });

    expect(modes).toEqual([]);
  });
});
