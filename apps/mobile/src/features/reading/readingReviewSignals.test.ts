import { describe, expect, it } from "vitest";

import { addReadingReviewSignal } from "./readingReviewSignals";

describe("addReadingReviewSignal", () => {
  it("records a content-review token signal for a tapped word", () => {
    const next = addReadingReviewSignal(
      {},
      {
        sourceId: "epub:book:2",
        sentenceIndex: 4,
        sentence: "A big deal requires clarity.",
        text: "Clarity",
      },
    );

    expect(Object.values(next)).toEqual([
      {
        signal_type: "reading_review_token",
        signal_key: "epub:book:2:4:clarity",
        sentence_index: 4,
        sentence_text: "A big deal requires clarity.",
        signal_text: "clarity",
        mark_count: 1,
        review_fail_count: 0,
        metadata: {
          source_id: "epub:book:2",
          is_collocation: false,
        },
      },
    ]);
  });

  it("deduplicates repeated taps on the same token and sentence", () => {
    const first = addReadingReviewSignal(
      {},
      {
        sourceId: "epub:book:2",
        sentenceIndex: 4,
        sentence: "A big deal requires clarity.",
        text: "big deal",
      },
    );
    const second = addReadingReviewSignal(first, {
      sourceId: "epub:book:2",
      sentenceIndex: 4,
      sentence: "A big deal requires clarity.",
      text: " big   deal ",
    });

    expect(second).toBe(first);
    expect(Object.values(second)[0].metadata.is_collocation).toBe(true);
  });
});
