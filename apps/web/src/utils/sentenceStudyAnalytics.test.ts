import { describe, expect, it } from "vitest";

import { buildSentenceStudyAnalyticsContext } from "./sentenceStudyAnalytics";

describe("sentenceStudyAnalytics", () => {
  it("uses the source id as stable content identity", () => {
    expect(buildSentenceStudyAnalyticsContext("epub:book-1:chapter-2")).toEqual(
      {
        source_type: "epub",
        content_id: "epub:book-1:chapter-2",
      },
    );
  });

  it("falls back to epub source type when source id is missing", () => {
    expect(buildSentenceStudyAnalyticsContext(undefined)).toEqual({
      source_type: "epub",
      content_id: undefined,
    });
  });
});
