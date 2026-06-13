import { describe, expect, it } from "vitest";

import {
  addReadingReviewSignal,
  reviewSignalsToLookupItems,
} from "./readingReviewSignals";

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

describe("reviewSignalsToLookupItems", () => {
  it("maps collected signals into lookup items for highlighting", () => {
    const signals = addReadingReviewSignal(
      addReadingReviewSignal(
        {},
        {
          sourceId: "epub:book:2",
          sentenceIndex: 4,
          sentence: "A big deal requires clarity.",
          text: "clarity",
        },
      ),
      {
        sourceId: "epub:book:2",
        sentenceIndex: 4,
        sentence: "A big deal requires clarity.",
        text: "big deal",
      },
    );

    const items = reviewSignalsToLookupItems(
      Object.values(signals),
      "epub:book:2",
    );

    expect(items).toEqual([
      {
        key: "epub:book:2:4:clarity",
        text: "clarity",
        sentence: "A big deal requires clarity.",
        sentenceIndex: 4,
        sourceId: "epub:book:2",
        createdAt: "",
        count: 1,
      },
      {
        key: "epub:book:2:4:big deal",
        text: "big deal",
        sentence: "A big deal requires clarity.",
        sentenceIndex: 4,
        sourceId: "epub:book:2",
        createdAt: "",
        count: 1,
      },
    ]);
  });

  it("returns an empty list when there are no signals", () => {
    expect(reviewSignalsToLookupItems([], "epub:book:2")).toEqual([]);
  });
});
