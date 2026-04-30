import { describe, expect, it } from "vitest";

import {
  getUnifiedArticleMetricLabel,
  getUnifiedArticleProgressLabel,
} from "./articleMetricLabel";

describe("getUnifiedArticleMetricLabel", () => {
  it("uses EPUB profile labels for page-like units", () => {
    expect(
      getUnifiedArticleMetricLabel({
        content_profile: "image_pages",
        sentence_count: 0,
      }),
    ).toBe("Image pages");

    expect(
      getUnifiedArticleMetricLabel({
        content_profile: "fixed_layout",
        sentence_count: 0,
      }),
    ).toBe("Fixed layout");

    expect(
      getUnifiedArticleMetricLabel({
        content_profile: "mixed",
        sentence_count: 4,
      }),
    ).toBe("Mixed · 4 sentences");
  });

  it("keeps legacy empty article fallback when no profile metadata exists", () => {
    expect(
      getUnifiedArticleMetricLabel({
        sentence_count: 0,
        word_count: 0,
      }),
    ).toBe("Read Article");
  });
});

describe("getUnifiedArticleProgressLabel", () => {
  it("uses unified content progress instead of study or legacy reading progress", () => {
    expect(
      getUnifiedArticleProgressLabel({
        sentence_count: 20,
        content_progress: {
          anchor: { kind: "sentence", index: 4 },
          current_index: 5,
          total: 20,
        },
        study_progress: { studied_count: 12, total: 20 },
        reading_progress: { current_index: 9, total: 20 },
      }),
    ).toBe("5/20 progress");
  });

  it("shows total units when content progress has not started", () => {
    expect(
      getUnifiedArticleProgressLabel({
        content_profile: "image_pages",
        content_progress: {
          anchor: null,
          current_index: 0,
          total: 8,
        },
      }),
    ).toBe("8 pages");
  });
});
