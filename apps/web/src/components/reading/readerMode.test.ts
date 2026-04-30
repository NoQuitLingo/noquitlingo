import { describe, expect, it } from "vitest";

import { getWebReaderChromeState } from "./readerMode";

describe("getWebReaderChromeState", () => {
  it("hides prose-only controls and sentence tracking for pure page content", () => {
    expect(
      getWebReaderChromeState({
        metadata: { content_profile: "image_pages", progress_unit: "page" },
        sentence_count: 0,
        blocks: [{ type: "image", image_path: "page-1.png" }],
      }),
    ).toEqual({
      readerMode: "page",
      showTextLearningControls: false,
      showCollocationControls: false,
      canUseSentenceTracker: false,
    });
  });

  it("keeps prose controls available for sentence content", () => {
    expect(
      getWebReaderChromeState({
        metadata: { content_profile: "prose", progress_unit: "sentence" },
        sentence_count: 2,
        blocks: [{ type: "paragraph", sentences: ["One.", "Two."] }],
      }),
    ).toEqual({
      readerMode: "prose",
      showTextLearningControls: true,
      showCollocationControls: true,
      canUseSentenceTracker: true,
    });
  });
});
