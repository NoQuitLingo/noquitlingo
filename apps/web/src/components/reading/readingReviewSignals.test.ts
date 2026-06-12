import { describe, expect, it } from "vitest";

import {
  addReadingReviewSignal,
  getReadingReviewSignalKey,
  removeReadingReviewSignal,
} from "./readingReviewSignals";

describe("web reading review signals", () => {
  it("adds and deduplicates content-review token signals", () => {
    const first = addReadingReviewSignal(
      {},
      {
        sourceId: "epub:book:2",
        sentenceIndex: 4,
        sentence: "A big deal requires clarity.",
        text: " big   deal ",
      },
    );
    const second = addReadingReviewSignal(first, {
      sourceId: "epub:book:2",
      sentenceIndex: 4,
      sentence: "A big deal requires clarity.",
      text: "big deal",
    });

    expect(second).toBe(first);
    expect(Object.values(second)).toEqual([
      expect.objectContaining({
        signal_key: "epub:book:2:4:big deal",
        signal_text: "big deal",
        metadata: { source_id: "epub:book:2", is_collocation: true },
      }),
    ]);
  });

  it("removes a signal by source sentence and text", () => {
    const key = getReadingReviewSignalKey({
      sourceId: "epub:book:2",
      sentenceIndex: 4,
      text: "clarity",
    });
    const current = addReadingReviewSignal(
      {},
      {
        sourceId: "epub:book:2",
        sentenceIndex: 4,
        sentence: "A big deal requires clarity.",
        text: "clarity",
      },
    );

    expect(removeReadingReviewSignal(current, key)).toEqual({});
  });
});
