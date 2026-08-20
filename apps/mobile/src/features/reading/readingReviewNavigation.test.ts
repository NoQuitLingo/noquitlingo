import { describe, expect, it } from "vitest";

import {
  getReadingReviewHighlightNavigationTarget,
  getReadingReviewHighlightSentenceIndexes,
} from "./readingReviewNavigation";

describe("reading review highlight navigation", () => {
  it("sorts and deduplicates valid highlighted sentence indexes", () => {
    expect(
      getReadingReviewHighlightSentenceIndexes(
        [
          { sentenceIndex: 8 },
          { sentenceIndex: 2 },
          { sentenceIndex: 8 },
          { sentenceIndex: -1 },
          { sentenceIndex: Number.NaN },
          { sentenceIndex: 20 },
        ],
        12,
      ),
    ).toEqual([2, 8]);
  });

  it("moves from the last programmatic highlight in either direction", () => {
    const input = {
      sentenceIndexes: [2, 8, 15],
      currentSentenceIndex: 5,
      navigatedSentenceIndex: 8,
    };

    expect(
      getReadingReviewHighlightNavigationTarget({
        ...input,
        direction: "up",
      }),
    ).toBe(2);
    expect(
      getReadingReviewHighlightNavigationTarget({
        ...input,
        direction: "down",
      }),
    ).toBe(15);
  });

  it("uses the visible sentence when the prior navigation cursor is stale", () => {
    expect(
      getReadingReviewHighlightNavigationTarget({
        sentenceIndexes: [2, 8, 15],
        currentSentenceIndex: 10,
        navigatedSentenceIndex: 6,
        direction: "up",
      }),
    ).toBe(8);
    expect(
      getReadingReviewHighlightNavigationTarget({
        sentenceIndexes: [2, 8, 15],
        currentSentenceIndex: 10,
        navigatedSentenceIndex: 6,
        direction: "down",
      }),
    ).toBe(15);
  });

  it("starts at the directional edge when the reader position is unknown", () => {
    expect(
      getReadingReviewHighlightNavigationTarget({
        sentenceIndexes: [2, 8, 15],
        currentSentenceIndex: null,
        navigatedSentenceIndex: null,
        direction: "down",
      }),
    ).toBe(2);
    expect(
      getReadingReviewHighlightNavigationTarget({
        sentenceIndexes: [2, 8, 15],
        currentSentenceIndex: null,
        navigatedSentenceIndex: null,
        direction: "up",
      }),
    ).toBe(15);
  });
});
