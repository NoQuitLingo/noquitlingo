import { describe, expect, it } from "vitest";

import {
  getReadingReviewHighlightNavigationTarget,
  getReadingReviewHighlightSentenceIndexes,
  getReadingReviewResumeSentenceIndex,
  getReadingReviewTargetAgenda,
  getReadingReviewTargetStudySets,
} from "./readingReviewNavigation";

describe("reading review highlight navigation", () => {
  it("builds emphasis sets only from the current review targets", () => {
    const targets = getReadingReviewTargetStudySets([
      { normalized_query: " Opaque ", query_type: "word" },
      { normalized_query: "Big   Deal", query_type: "phrase" },
      { normalized_query: "opaque", query_type: "word" },
    ]);

    expect(Array.from(targets.wordSet)).toEqual(["opaque"]);
    expect(Array.from(targets.phraseSet)).toEqual(["big deal"]);
    expect(targets.wordSet.has("unrelated")).toBe(false);
  });

  it("builds a fixed target agenda and marks only matching repeated lookups", () => {
    const agenda = getReadingReviewTargetAgenda(
      [
        {
          normalized_query: " Opaque ",
          query_type: "word",
          sentence_index: 4,
          sentence_text: "The rule was opaque.",
        },
        {
          normalized_query: "Big   Deal",
          query_type: "phrase",
          sentence_index: 8,
          sentence_text: "It was a big deal.",
        },
        {
          normalized_query: "opaque",
          query_type: "word",
          sentence_index: 4,
          sentence_text: "Duplicate evidence.",
        },
      ],
      [
        {
          normalized_query: "opaque",
          query_type: "word",
          sentence_index: 4,
        },
        {
          normalized_query: "new lookup",
          query_type: "phrase",
          sentence_index: 10,
        },
      ],
    );

    expect(agenda).toEqual([
      {
        key: '[4,"word","opaque"]',
        queryType: "word",
        text: "opaque",
        sentenceIndex: 4,
        sentenceText: "The rule was opaque.",
        wasLookedUpAgain: true,
      },
      {
        key: '[8,"phrase","big deal"]',
        queryType: "phrase",
        text: "big deal",
        sentenceIndex: 8,
        sentenceText: "It was a big deal.",
        wasLookedUpAgain: false,
      },
    ]);
    expect(agenda.some((item) => item.text === "new lookup")).toBe(false);
  });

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

  it("resumes on the next review highlight instead of an unhighlighted viewport edge", () => {
    expect(
      getReadingReviewResumeSentenceIndex({
        sentenceIndexes: [5, 12, 20],
        progressSentenceIndex: 9,
      }),
    ).toBe(12);
    expect(
      getReadingReviewResumeSentenceIndex({
        sentenceIndexes: [5, 12, 20],
        progressSentenceIndex: 20,
      }),
    ).toBe(20);
    expect(
      getReadingReviewResumeSentenceIndex({
        sentenceIndexes: [5, 12, 20],
        progressSentenceIndex: 25,
      }),
    ).toBe(20);
  });

  it("keeps raw progress when the review has no highlighted evidence", () => {
    expect(
      getReadingReviewResumeSentenceIndex({
        sentenceIndexes: [],
        progressSentenceIndex: 9,
      }),
    ).toBe(9);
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
