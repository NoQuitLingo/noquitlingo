import { describe, expect, it, vi } from "vitest";

import { createReadingBenchmarkAsyncCollocationStore } from "./readingBenchmarkAsyncStore";
import { getReadingBenchmarkData } from "./readingBenchmarkData";

describe("reading benchmark async collocation store", () => {
  it("starts empty and publishes matching sentence batches to subscribers", () => {
    const data = getReadingBenchmarkData();
    const sentence = data.allSentences[0];
    const store = createReadingBenchmarkAsyncCollocationStore({ data });
    const listener = vi.fn();

    store.subscribeSentences([sentence], listener);

    expect(store.getCollocations(sentence)).toBeUndefined();

    const report = store.publishBatch([sentence], { reason: "test" });

    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.getCollocations(sentence)?.length).toBeGreaterThan(0);
    expect(report).toMatchObject({
      sentenceCount: 1,
      listenerCount: 1,
      pendingBatchCount: 0,
      reason: "test",
    });
  });

  it("tracks scheduled pending batches deterministically", () => {
    vi.useFakeTimers();
    try {
      const data = getReadingBenchmarkData();
      const sentence = data.allSentences[1];
      const store = createReadingBenchmarkAsyncCollocationStore({ data });
      const listener = vi.fn();

      store.subscribeSentences([sentence], listener);
      store.scheduleBatch([sentence], { batchId: 12, delayMs: 250 });

      expect(store.getSnapshot()).toMatchObject({ pendingBatchCount: 1 });
      expect(store.getCollocations(sentence)).toBeUndefined();

      vi.advanceTimersByTime(250);

      expect(listener).toHaveBeenCalledTimes(1);
      expect(store.getSnapshot()).toMatchObject({ pendingBatchCount: 0 });
      expect(store.getCollocations(sentence)?.length).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
