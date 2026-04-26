import { describe, expect, it } from "vitest";

import { formatLookupButtonLabel, formatReadingMetaLine } from "./readingHeader";

describe("formatReadingMetaLine", () => {
  it("summarizes reading source, sentence count, and word count", () => {
    expect(
      formatReadingMetaLine({
        filename: "TheEconomist.2026.04.epub",
        sentenceCount: 12,
        wordCount: 240,
      }),
    ).toBe("TheEconomist.2026.04.epub · 12 sentences · 240 words");
  });

  it("omits missing fields", () => {
    expect(formatReadingMetaLine({ sentenceCount: 1 })).toBe("1 sentence");
  });
});

describe("formatLookupButtonLabel", () => {
  it("includes the lookup count when available", () => {
    expect(formatLookupButtonLabel(0)).toBe("LOOKUPS");
    expect(formatLookupButtonLabel(3)).toBe("LOOKUPS 3");
  });
});
