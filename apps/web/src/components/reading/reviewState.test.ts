import { describe, expect, it } from "vitest";

import {
  getReadingReviewSessionArticleId,
  READING_LOOKUP_PANEL_Z_INDEX,
  READING_REVIEW_PANEL_Z_INDEX,
  READING_REVIEW_SIDEBAR_Z_INDEX,
  WORD_INSPECTOR_Z_INDEX,
} from "./reviewState";

describe("reading review state", () => {
  it("uses a stable article id when review article data is hydrated", () => {
    const initialArticle = {
      id: "epub:book:0",
      title: "Chapter 1",
    };
    const hydratedArticle = {
      ...initialArticle,
      studyWordSet: new Set(["speculation"]),
      studyPhraseSet: new Set(["due diligence"]),
      metadata: { resume_anchor: { kind: "sentence", index: 0 } },
    };

    expect(getReadingReviewSessionArticleId(initialArticle)).toBe(
      "epub:book:0",
    );
    expect(getReadingReviewSessionArticleId(hydratedArticle)).toBe(
      "epub:book:0",
    );
  });

  it("keeps the review panel below lookups and word inspector layers", () => {
    expect(READING_REVIEW_PANEL_Z_INDEX).toBeLessThan(
      READING_LOOKUP_PANEL_Z_INDEX,
    );
    expect(READING_REVIEW_PANEL_Z_INDEX).toBeLessThan(
      WORD_INSPECTOR_Z_INDEX,
    );
    expect(READING_REVIEW_SIDEBAR_Z_INDEX).toBeLessThan(
      READING_LOOKUP_PANEL_Z_INDEX,
    );
    expect(READING_REVIEW_SIDEBAR_Z_INDEX).toBeLessThan(
      WORD_INSPECTOR_Z_INDEX,
    );
  });
});
