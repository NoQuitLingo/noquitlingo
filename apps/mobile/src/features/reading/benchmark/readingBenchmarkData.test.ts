import { describe, expect, it } from "vitest";

import { getReadingBenchmarkData } from "./readingBenchmarkData";

describe("reading benchmark data", () => {
  it("prepares the HAR-backed article, lookup logs, and collocation results", () => {
    const data = getReadingBenchmarkData();

    expect(data.sourceId).toBe("epub:065eafb32f935ab9:2");
    expect(data.article.title).toBe(
      "The Multibillion-Dollar Foundation That Controls the Humanities",
    );
    expect(data.article.blocks).toHaveLength(71);
    expect(data.allSentences).toHaveLength(228);
    expect(data.lookupLogs).toHaveLength(117);
    expect(data.lookupItems.length).toBeGreaterThan(100);
    expect(data.masteredLookupTexts.size).toBe(2);
    expect(data.collocationSentenceCount).toBe(data.allSentences.length);
    expect(data.collocationSentenceCount).toBe(228);
    expect(data.collocationCount).toBeGreaterThan(84);
  });

  it("builds a repeated long corpus variant for stress benchmarking", () => {
    const baseline = getReadingBenchmarkData();
    const longCorpus = getReadingBenchmarkData({ repeatCount: 3 });

    expect(longCorpus.corpusVariant).toBe("repeat-3x");
    expect(longCorpus.repeatCount).toBe(3);
    expect(longCorpus.article.blocks).toHaveLength(baseline.article.blocks.length * 3);
    expect(longCorpus.allSentences).toHaveLength(baseline.allSentences.length * 3);
    expect(longCorpus.collocationSentenceCount).toBe(
      baseline.collocationSentenceCount,
    );
    expect(longCorpus.collocationCount).toBe(baseline.collocationCount);
    expect(longCorpus.lookupItems.length).toBe(baseline.lookupItems.length);
  });
});
