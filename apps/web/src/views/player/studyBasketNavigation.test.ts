import { describe, expect, it } from "vitest";
import { getAdjacentStudyBasketItemKey } from "./studyBasketNavigation";

const items = {
  lookupItems: [
    {
      key: "lookup-1",
      kind: "word" as const,
      learningLanguage: "en" as const,
      canonicalText: "first",
      text: "first",
      sentence: "First lookup.",
      sentenceIndex: 1,
      sourceId: "podcast:1:1",
      count: 1,
    },
  ],
  bookmarkedSentences: [
    {
      key: "sentence-1",
      sentence: "Saved sentence.",
      sentenceIndex: 2,
      sourceId: "podcast:1:2",
    },
  ],
  sortedUnclearMarks: [
    {
      key: "unclear-1",
      sentence: "Unclear sentence.",
      sentenceIndex: 3,
      sourceId: "podcast:1:3",
      startTime: 3,
      endTime: 4,
      markCount: 1,
      jumpCount: 0,
      lastMarkedAt: new Date(0).toISOString(),
      autoReplayCountUsed: 1,
    },
  ],
};

describe("getAdjacentStudyBasketItemKey", () => {
  it("navigates items in their visible section order", () => {
    expect(
      getAdjacentStudyBasketItemKey({
        ...items,
        direction: "next",
        selectedStudyBasketItemKey: "lookup:lookup-1",
        anchorStudyBasketItemKey: null,
      }),
    ).toBe("sentence:sentence-1");
    expect(
      getAdjacentStudyBasketItemKey({
        ...items,
        direction: "next",
        selectedStudyBasketItemKey: "sentence:sentence-1",
        anchorStudyBasketItemKey: null,
      }),
    ).toBe("unclear:unclear-1");
    expect(
      getAdjacentStudyBasketItemKey({
        ...items,
        direction: "next",
        selectedStudyBasketItemKey: "unclear:unclear-1",
        anchorStudyBasketItemKey: null,
      }),
    ).toBeNull();
  });

  it("moves in the requested direction from the playback anchor", () => {
    expect(
      getAdjacentStudyBasketItemKey({
        ...items,
        direction: "next",
        selectedStudyBasketItemKey: null,
        anchorStudyBasketItemKey: "sentence:sentence-1",
      }),
    ).toBe("unclear:unclear-1");
    expect(
      getAdjacentStudyBasketItemKey({
        ...items,
        direction: "previous",
        selectedStudyBasketItemKey: null,
        anchorStudyBasketItemKey: "sentence:sentence-1",
      }),
    ).toBe("lookup:lookup-1");
  });

  it("does not reactivate the playback anchor at a boundary", () => {
    expect(
      getAdjacentStudyBasketItemKey({
        ...items,
        direction: "previous",
        selectedStudyBasketItemKey: null,
        anchorStudyBasketItemKey: "lookup:lookup-1",
      }),
    ).toBeNull();
    expect(
      getAdjacentStudyBasketItemKey({
        ...items,
        direction: "next",
        selectedStudyBasketItemKey: null,
        anchorStudyBasketItemKey: "unclear:unclear-1",
      }),
    ).toBeNull();
  });
});
