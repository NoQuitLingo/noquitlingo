import { describe, expect, it } from "vitest";

import {
  addReadingReviewSignal,
  reviewSignalsToLookupItems,
} from "./readingReviewSignals";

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
        key: 'reading-evidence-v1:["epub:book:2",4,"word","clarity"]',
        text: "clarity",
        sentence: "A big deal requires clarity.",
        sentenceIndex: 4,
        sourceId: "epub:book:2",
        createdAt: "",
        count: 1,
      },
      {
        key: 'reading-evidence-v1:["epub:book:2",4,"phrase","big deal"]',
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
