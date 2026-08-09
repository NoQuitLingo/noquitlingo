import { describe, expect, it } from "vitest";

import { buildLookupReviewPayload } from "./readingAutoReview";

describe("buildLookupReviewPayload", () => {
  it("builds the same review-create payload web uses for vocabulary lookups", () => {
    expect(
      buildLookupReviewPayload({
        sourceId: "epub:book:1",
        sentenceIndex: 7,
        sentence: "Clarity matters.",
        text: " Clarity ",
      }),
    ).toEqual({
      source_id: "epub:book:1",
      sentence_index: 7,
      sentence_text: "Clarity matters.",
      highlighted_items: ["clarity"],
      difficulty_type: "vocabulary",
      enrollment_reason: "lookup",
    });
  });

  it("falls back to the normalized lookup text when the sentence is missing", () => {
    expect(
      buildLookupReviewPayload({
        sourceId: "epub:book:1",
        sentenceIndex: Number.NaN,
        sentence: "",
        text: "big   deal",
      }),
    ).toMatchObject({
      sentence_index: 0,
      sentence_text: "big deal",
      highlighted_items: ["big deal"],
    });
  });

  it("returns null without a source id or lookup text", () => {
    expect(
      buildLookupReviewPayload({
        sourceId: "",
        sentenceIndex: 0,
        sentence: "Clarity matters.",
        text: "clarity",
      }),
    ).toBeNull();
    expect(
      buildLookupReviewPayload({
        sourceId: "epub:book:1",
        sentenceIndex: 0,
        sentence: "Clarity matters.",
        text: " ",
      }),
    ).toBeNull();
  });
});
