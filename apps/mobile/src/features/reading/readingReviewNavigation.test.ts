import { describe, expect, it, vi } from "vitest";

import {
  getReadingReviewHighlightNavigationTarget,
  getReadingReviewHighlightSentenceIndexes,
  jumpToReadingReviewSentence,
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

describe("jumpToReadingReviewSentence", () => {
  it("materializes the owner row before centering a review target", () => {
    const jumpToSentence = vi.fn();
    const renderer = {
      jumpToSentence,
      publishCurrentAnchor: vi.fn(),
    };

    expect(jumpToReadingReviewSentence({ renderer, sentenceIndex: 38 })).toBe(
      true,
    );
    expect(jumpToSentence).toHaveBeenCalledWith(38, {
      animated: true,
      align: "center",
      preferItemIndex: true,
      onSettled: undefined,
    });
  });

  it("supports non-animated session opening and a missing renderer", () => {
    const onSettled = vi.fn();
    const jumpToSentence = vi.fn();
    const renderer = {
      jumpToSentence,
      publishCurrentAnchor: vi.fn(),
    };

    expect(
      jumpToReadingReviewSentence({
        renderer,
        sentenceIndex: 16,
        animated: false,
        onSettled,
      }),
    ).toBe(true);
    expect(jumpToSentence).toHaveBeenCalledWith(16, {
      animated: false,
      align: "center",
      preferItemIndex: true,
      onSettled,
    });
    expect(
      jumpToReadingReviewSentence({ renderer: null, sentenceIndex: 16 }),
    ).toBe(false);
  });
});
