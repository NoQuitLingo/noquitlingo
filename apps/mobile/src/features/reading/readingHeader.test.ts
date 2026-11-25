import { describe, expect, it } from "vitest";

import {
  formatLookupButtonLabel,
  formatReadingMetaLine,
  getReadingDisplayFilename,
  getReadingLookupTriggerStyle,
} from "./readingHeader";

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

  it("omits a generated managed EPUB filename but keeps chapter counts", () => {
    expect(
      formatReadingMetaLine({
        filename: "MANAGED-12345678-1234-4234-8234-123456789ABC.EPUB",
        sentenceCount: 11,
      }),
    ).toBe("11 sentences");
    expect(getReadingDisplayFilename("managed-forests.epub")).toBe(
      "managed-forests.epub",
    );
    const pdfFilename = "managed-12345678-1234-4234-8234-123456789abc.pdf";
    expect(getReadingDisplayFilename(pdfFilename)).toBe(pdfFilename);
  });

  it("never exposes internal local-cache artifact names", () => {
    expect(
      formatReadingMetaLine({
        filename: "local-cache/anatomy-101.epub",
        sentenceCount: 12,
        wordCount: 240,
      }),
    ).toBe("12 sentences · 240 words");
    expect(
      getReadingDisplayFilename("Local cache: Anatomy 101.epub"),
    ).toBeNull();
    expect(getReadingDisplayFilename("TheEconomist.2026.04.epub")).toBe(
      "TheEconomist.2026.04.epub",
    );
  });
});

describe("formatLookupButtonLabel", () => {
  it("includes the lookup count when available", () => {
    expect(formatLookupButtonLabel(0)).toBe("LOOKUPS");
    expect(formatLookupButtonLabel(3)).toBe("LOOKUPS 3");
  });

  it("does not announce an empty lookup count while logs are loading", () => {
    expect(formatLookupButtonLabel(0, true)).toBe("LOOKUPS loading");
  });
});

describe("getReadingLookupTriggerStyle", () => {
  it("positions the lookup trigger at the right middle of the reading page", () => {
    expect(getReadingLookupTriggerStyle()).toMatchObject({
      position: "absolute",
      right: 0,
      top: "50%",
      transform: [{ translateY: -32 }],
      borderRightWidth: 0,
      borderTopLeftRadius: 16,
      borderBottomLeftRadius: 16,
      zIndex: 30,
    });
  });
});
