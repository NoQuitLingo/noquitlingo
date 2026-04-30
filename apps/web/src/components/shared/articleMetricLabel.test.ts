import { describe, expect, it } from "vitest";

import { getUnifiedArticleMetricLabel } from "./articleMetricLabel";

describe("getUnifiedArticleMetricLabel", () => {
  it("uses EPUB profile labels for page-like units", () => {
    expect(
      getUnifiedArticleMetricLabel({
        source_id: "epub:book:1",
        title: "Image chapter",
        content_profile: "image_pages",
        sentence_count: 0,
      }),
    ).toBe("Image pages");

    expect(
      getUnifiedArticleMetricLabel({
        source_id: "epub:book:2",
        title: "Fixed chapter",
        content_profile: "fixed_layout",
        sentence_count: 0,
      }),
    ).toBe("Fixed layout");

    expect(
      getUnifiedArticleMetricLabel({
        source_id: "epub:book:3",
        title: "Mixed chapter",
        content_profile: "mixed",
        sentence_count: 4,
      }),
    ).toBe("Mixed · 4 sentences");
  });

  it("keeps legacy empty article fallback when no profile metadata exists", () => {
    expect(
      getUnifiedArticleMetricLabel({
        source_id: "epub:book:4",
        title: "Legacy empty chapter",
        sentence_count: 0,
        word_count: 0,
      }),
    ).toBe("Read Article");
  });
});
