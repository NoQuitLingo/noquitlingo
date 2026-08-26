import { describe, expect, it } from "vitest";

import {
  addReadingReviewSignal,
  getReadingReviewSignalKey,
  removeReadingReviewSignal,
  replaceReadingReviewSignal,
} from "./readingReviewSignals";

describe("reading review signals", () => {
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
        signal_key: 'reading-evidence-v1:["epub:book:2",4,"word","clarity"]',
        query_type: "word",
        normalized_query: "clarity",
        sentence_index: 4,
        sentence_text: "A big deal requires clarity.",
        observed_at: "",
        metadata: {
          source_id: "epub:book:2",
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
    expect(Object.values(second)[0].query_type).toBe("phrase");
  });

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
        signal_key: 'reading-evidence-v1:["epub:book:2",4,"phrase","big deal"]',
        normalized_query: "big deal",
        metadata: { source_id: "epub:book:2" },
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

  it("keeps the same map for invalid additions and missing removals", () => {
    const current = {};

    expect(
      addReadingReviewSignal(current, {
        sourceId: " ",
        sentenceIndex: Number.NaN,
        sentence: "",
        text: "clarity",
      }),
    ).toBe(current);
    expect(removeReadingReviewSignal(current, "missing")).toBe(current);
  });

  it("replaces an optimistic key with the server-canonical signal key", () => {
    const optimistic = addReadingReviewSignal(
      {},
      {
        sourceId: "epub:book:2",
        sentenceIndex: 4,
        sentence: "A learner’s choice.",
        text: "learner’s choice",
      },
    );
    const optimisticKey = Object.keys(optimistic)[0];
    const persisted = {
      ...Object.values(optimistic)[0],
      signal_key:
        'reading-evidence-v1:["epub:book:2",4,"phrase","learner\'s choice"]',
      normalized_query: "learner's choice",
      observed_at: "2026-08-10T12:00:00Z",
    };

    expect(
      replaceReadingReviewSignal(optimistic, optimisticKey, persisted),
    ).toEqual({ [persisted.signal_key]: persisted });
  });
});
