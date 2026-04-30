import { describe, expect, it } from "vitest";

import { resolveReadingSentenceStudySourceId } from "./readingSentenceStudy";

describe("resolveReadingSentenceStudySourceId", () => {
  it("returns null for unsupported reading bundles", () => {
    expect(
      resolveReadingSentenceStudySourceId(
        {
          id: "0",
          source_id: "epub:comic:0",
          metadata: {
            filename: "comic.epub",
            capabilities: { supports_sentence_study: false },
          },
          blocks: [{ type: "image", image_path: "Images/page.jpg" }],
        },
        "epub:comic:0",
      ),
    ).toBeNull();
  });

  it("keeps existing fallback source id behavior for capable bundles", () => {
    expect(
      resolveReadingSentenceStudySourceId(
        {
          id: 2,
          metadata: { filename: "book.epub" },
          blocks: [{ type: "paragraph", sentences: ["One.", "Two.", "Three."] }],
        },
        "epub:book:2",
      ),
    ).toBe("epub:book:2");
  });
});
